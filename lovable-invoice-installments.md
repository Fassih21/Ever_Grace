# Lovable editor request for invoice installments

Apply the database changes below to the Evergrace project before deploying the app changes. Inspect the live schema first because the repository snapshot predates some billing columns and RPCs.

1. Add `public.visit_invoices` with `id uuid` as the primary key, `appointment_id uuid NOT NULL UNIQUE` referencing `appointments`, `patient_id uuid NOT NULL` referencing `patients`, `inv_date date NOT NULL`, `inv_time time` nullable, `items jsonb NOT NULL` (an array of `{name, qty, price}` objects), `total integer NOT NULL`, `discount integer NOT NULL`, and `created_at timestamptz NOT NULL DEFAULT now()`. Enable RLS and allow active clinic owners and managers to select rows under the same access rules as appointments. Grant authenticated users read access and route writes through the RPC. Keep legacy `walkin_invoices` rows and their dashboard reporting intact. New saves go to `visit_invoices`, so the existing dashboard counts the new charges and payments through `appointments` and `payments` once.
2. Support completed walk-in visits with no schedule slot and, when the procedure has no matching service, no service ID. Allow `appointments.start_slot` and `appointments.service_id` to be null for walk-ins and preserve their foreign keys and required values for scheduled bookings. Adapt the live no-overlap constraint so it applies only to rows with a non-null `start_slot`, while preserving its existing predicate for scheduled bookings. PostgreSQL treats a range with null boundaries as unbounded. Ensure existing slotless visits remain payable through `receive_appointment_payment` and visible in `appointment_balance`. Preserve existing appointment write permissions and payment guards.
3. Add the RPC below as a `SECURITY DEFINER` function with a fixed search path and explicit schema qualification. Revoke default execution from `PUBLIC` and `anon`, grant it to `authenticated`, and enforce the active owner/manager check inside the RPC before any reads or writes. Return exactly one `visit_invoices` row on success. Reload the PostgREST schema cache after applying the changes.

```sql
public.save_visit_invoice(
  p_invoice_id uuid,
  p_appointment_id uuid,
  p_phone text,
  p_name text,
  p_gender text,
  p_date date,
  p_time time,
  p_items jsonb,
  p_discount integer,
  p_paid integer,
  p_method public.payment_method
) RETURNS SETOF public.visit_invoices
```

The RPC must do the following in one transaction.

- Serialize submissions with the same `p_invoice_id`, including concurrent retries. Return the original saved row when that ID already exists, even if a network failure caused the client to retry after commit. A per-invoice transaction advisory lock followed by a lookup is one way to do this. Do the authorization check before the lookup.
- Validate the normalized Pakistani mobile number (`^03[0-9]{9}$`), nonblank name, date, nonempty items, and positive numeric quantities and unit prices. Derive the subtotal from the items and validate it as whole PKR in the integer range. Enforce `0 <= p_discount <= subtotal` and `p_paid >= 0`. Store `total = subtotal - p_discount` and the rupee discount. Require a valid payment method for a positive payment.
- For a supplied `p_appointment_id`, lock the payable `booked`, `completed`, or `on_hold` appointment row, verify that its patient owns the supplied phone, and then check `visit_invoices` by appointment ID. If another submission already saved an invoice for the visit, return that row without changing the visit or inserting another payment. Otherwise update the appointment's payable total and discount. Sum its existing nonvoided payments under the same lock and reject a total below those payments or a new payment above the remaining amount. Preserve the visit's date, service, slot, and status. Update the patient's gender when one is supplied.
- For `p_appointment_id IS NULL`, upsert the patient by phone, preserving their existing name and updating gender when supplied. Create one completed, slotless appointment for `p_date` using the payable total and discount. Use a matching service for the first procedure if one is available. Leave the service null when the item is custom. Reject `p_paid` above the payable total.
- Save exactly one `visit_invoices` row linked to the visit. For `p_paid > 0`, append one `payments` row linked to the same patient and appointment using `p_method`, the authenticated actor, and the normal `paid_at` default. Use the existing `receive_appointment_payment` RPC if its live validation is compatible, or insert under the existing append-only trigger. For `p_paid = 0`, create zero payment rows. Roll back patient, appointment, invoice, and payment writes together on any failure.

4. Append a boolean `has_invoice` to the existing `appointment_balance` view, true when the appointment has a `visit_invoices` row. Preserve column order, existing grants and security settings, and calculation of `paid_total` and `balance` from nonvoided payments. The app uses the flag to include an invoiced scheduled visit with no payments in Pending, while retaining the existing eligibility rules for other bookings.

Verify in a test project with the clinic roles and live schema.

- Save 96,000 subtotal with 63,000 discount and 10,000 received. Expect one visit for 33,000, one 10,000 payment, 23,000 on the visit and Pending list, and a 10,000 dashboard collection increase.
- Retry with the original UUID, including two concurrent calls, and resubmit with a fresh UUID against that appointment. Expect the same invoice and no increase to collection or pending. Separately verify attaching an invoice to an existing scheduled visit with prior payments only appends the new amount.
- Use Receive on the patient detail page for 5,000, then 18,000. Expect the balance to move to 18,000, then zero, with the fully settled visit clearing from Pending and two more ledger rows.
- Save with zero received. Expect the full unpaid total in Pending and zero payment rows. Reject overpayment with no partial writes. Verify that a same-day scheduled appointment can still be booked after creating a slotless invoice.
- Confirm an inactive user, anonymous user, or user without a clinic role cannot save or read invoices. Confirm legacy walk-in rows still download and count once on the dashboard.
