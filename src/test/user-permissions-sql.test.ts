import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const forward = readFileSync("lovable-user-permissions.review.sql", "utf8");
const rollback = readFileSync("lovable-user-permissions.rollback.sql", "utf8");
const walkInSignature = "public.save_walkin_invoice(text,text,date,jsonb,integer,integer,integer,public.payment_method)";
const liveDefinition = [
  "CREATE OR REPLACE FUNCTION public.save_walkin_invoice(p_phone text, p_name text, p_date date, p_items jsonb, p_total integer, p_discount integer, p_paid integer, p_method payment_method)",
  "RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$",
  "DECLARE v_phone text; v_pid uuid; v_id uuid; BEGIN",
  "IF NOT public.is_active_user() OR NOT(public.has_role(auth.uid(),'owner') OR public.has_role(auth.uid(),'manager')) THEN RAISE EXCEPTION 'Not authorized'; END IF;",
  "IF COALESCE(p_total,0)<=0 OR COALESCE(p_discount,0)<0 OR p_paid IS DISTINCT FROM p_total OR p_method IS NULL THEN RAISE EXCEPTION 'Walk-in invoice must be paid in full'; END IF;",
  "v_phone:=regexp_replace(COALESCE(p_phone,''),'[^0-9]','','g'); IF length(v_phone)=12 AND left(v_phone,2)='92' THEN v_phone:='0'||right(v_phone,10); END IF;",
  "IF v_phone !~ '^03[0-9]{9}$' OR NULLIF(btrim(p_name),'') IS NULL THEN RAISE EXCEPTION 'Enter a valid Pakistani mobile number and patient name'; END IF;",
  "INSERT INTO public.patients(name,phone,created_by) VALUES(btrim(p_name),v_phone,auth.uid()) ON CONFLICT(phone) DO UPDATE SET name=public.patients.name RETURNING id INTO v_pid;",
  "INSERT INTO public.walkin_invoices(patient_id,inv_date,items,total,discount,paid,method) VALUES(v_pid,p_date,COALESCE(p_items,'[]'),p_total,COALESCE(p_discount,0),p_paid,p_method) RETURNING id INTO v_id;",
  "RETURN v_id; END $function$",
].join(" ");

function capture(pattern: RegExp, source = forward) {
  const value = pattern.exec(source)?.[1];
  if (value === undefined) throw new Error("Missing SQL fragment for " + pattern.source);
  return value;
}

function sqlLiteral(value: string) {
  return value.replaceAll("''", "'");
}

// Exercise the shipped expressions without executing a migration. For these
// SQL tokens, PostgreSQL's word edges and space class map to JS boundaries.
function sqlRegex(pattern: string, flags: string) {
  return new RegExp(pattern.replaceAll("[[:space:]]", "\\s").replace(/\\[mM]/g, "\\b"), flags);
}

const guardPattern = sqlRegex(capture(/regexp_matches\(v_function\.prosrc,\s*'([^']+)', 'gi'\)/), "gis");
const normalizePattern = sqlRegex(capture(/regexp_replace\(v_match\[2\],\s*'([^']+)', '', 'gi'\)/), "gi");
const prefixTokens = sqlRegex(capture(/regexp_replace\(v_prefix, \$prefix\$([\s\S]+?)\$prefix\$, ' ', 'g'\)/), "gs");
const entryPattern = sqlRegex(capture(/if v_prefix !~\* '([^']+)'/), "is");
const nestedBlockPattern = sqlRegex(capture(/or v_prefix ~\* '([^']+)'/), "is");
const owner = sqlLiteral(capture(/v_owner constant text := '((?:[^']|'')+)';/));
const manager = sqlLiteral(capture(/v_manager constant text := '((?:[^']|'')+)';/));
const rolePatterns = [owner, manager, owner + "or" + manager, manager + "or" + owner];
const roleCases = capture(/where v_old_condition in \(([\s\S]+?)\n\s*\)/);
const invoiceRoleCheck = sqlLiteral(capture(/or v_old_condition =\s*'((?:[^']|'')+)' then/));
const acceptedConditions = new Set([
  ...[...roleCases.matchAll(/(?:'([^']+)' \|\| )?roles\.condition(?: \|\| '([^']+)')?/g)]
    .flatMap(([, before, after]) => rolePatterns.map((roles) => (before ?? "") + roles + (after ?? ""))),
  invoiceRoleCheck,
]);

function leadingGuard(body: string) {
  const candidates = [...body.matchAll(guardPattern)].filter(([, , predicate]) => {
    const normalized = predicate!.replace(normalizePattern, "").replace(/[()]/g, "")
      .toLowerCase().replaceAll("selectauth.uid", "auth.uid");
    return acceptedConditions.has(normalized);
  });
  if (candidates.length !== 1) return undefined;
  const guard = candidates[0]!;
  const prefix = body.slice(0, guard.index).replace(prefixTokens, " ");
  return entryPattern.test(prefix) && !nestedBlockPattern.test(prefix) ? guard : undefined;
}

const body = capture(/\$function\$([\s\S]+?)\$function\$/, liveDefinition);
const originalGuard = "IF NOT public.is_active_user() OR NOT(public.has_role(auth.uid(),'owner') OR public.has_role(auth.uid(),'manager')) THEN RAISE EXCEPTION 'Not authorized'; END IF;";

describe("user permissions SQL", () => {
  it("matches the exact live walk-in guard immediately after BEGIN", () => {
    const match = leadingGuard(body);
    expect(match?.[0]).toBe(originalGuard);
    expect(body.slice(0, match?.index)).toBe(" DECLARE v_phone text; v_pid uuid; v_id uuid; BEGIN ");
    expect(leadingGuard(body.replace(originalGuard, originalGuard.replaceAll("public.", "")))).toBeDefined();
  });

  it("checks the outer entry point when comments, declarations or nested blocks contain BEGIN", () => {
    const commented = body.replace("BEGIN IF", "BEGIN /* BEGIN */ -- first guard\nIF")
      .replace("DECLARE", "DECLARE v_note text := 'BEGIN -- label';");
    expect(leadingGuard(commented)?.[0]).toBe(originalGuard);
    expect(leadingGuard(body.replace("BEGIN IF", "BEGIN PERFORM 1; IF"))).toBeUndefined();
    expect(leadingGuard(body.replace("BEGIN IF", "BEGIN PERFORM 1; BEGIN IF"))).toBeUndefined();
  });

  it("uses all three creation grants and preserves the patient and invoice statements", () => {
    const rule = /\('save_walkin_invoice',\s*'([^']+)',\s*array\[(\d+)\],\s*(\d+),\s*array\[([^\]]+)\]\)/.exec(forward);
    expect(rule?.slice(1)).toEqual(["invoices.create", "8", "1", "'p_phone','p_name','p_total','p_paid'"]);
    const extraGuards = capture(/when 'save_walkin_invoice' then \$gate\$([\s\S]+?)\$gate\$/);
    expect([...extraGuards.matchAll(/perform public\.clinic_require_permission\('([^']+)'\);/g)].map((match) => match[1]))
      .toEqual(["patients.create", "billing.create"]);
    const guardReplacement = "perform public.clinic_require_permission('" + rule?.[1] + "');" + extraGuards;
    const rewritten = body.replace(leadingGuard(body)![0], guardReplacement);
    const unchangedSuffix = body.slice(body.indexOf("IF COALESCE(p_total,0)"));
    expect(rewritten).toBe(" DECLARE v_phone text; v_pid uuid; v_id uuid; BEGIN " + guardReplacement + " " + unchangedSuffix);
    expect(rewritten).not.toMatch(/\b(has_role|user_roles)\b/i);
  });

  it("includes the exact overload in the forward and rollback journal checks", () => {
    expect(capture(/v_routines constant text\[\] := array\[([\s\S]+?)\];/)).toContain("'save_walkin_invoice'");
    expect(forward).toContain("to_regprocedure('" + walkInSignature + "')");
    expect(forward).toContain("(20, pg_get_functiondef(v_object.oid))");
    expect(rollback).toContain("to_regprocedure('" + walkInSignature + "')");
    expect(rollback).toContain("execute v_restore.statement");
  });

  it("still recognizes the role guards in the historical booking, payroll and invoice SQL", () => {
    const uncovered = new Set([
      "book_appointment", "receive_appointment_payment", "save_staff_profile", "record_staff_advance",
      "create_staff_salary", "mark_staff_salary_paid", "save_visit_invoice", "update_visit_invoice",
    ]);
    for (const path of [
      "drizzle/migrations/0000_evergrace_clinic_schema.sql",
      "lovable-staff-payroll.sql",
      "lovable-invoice-edits.sql",
    ]) {
      const sql = readFileSync(path, "utf8");
      for (const [, name, source] of sql.matchAll(/^\s*create (?:or replace )?function public\.(\w+)\([\s\S]*?\bas \$\$([\s\S]*?)\$\$;/gim)) {
        if (uncovered.delete(name!)) expect(leadingGuard(source!), name).toBeDefined();
      }
    }
    expect([...uncovered]).toEqual([]);
  });
});
