/**
 * A refused screen build paints credit wording ("Add credit"), never a plan or
 * upgrade prompt. The refusal arrives as the declared credit_required envelope
 * the ledger produces (add a card, out of credit, payment failed, monthly cap).
 */

import { describe, expect, it } from "vitest";

import {
  ADD_CREDIT,
  buildAppHtml,
  declaredLineHtml,
  htmlContractViolations,
  parseToolResult,
  NOT_RETURNED,
  refusalHeadline,
  OPEN_THE_LOOKUP,
  type DeclaredBody,
} from "../src/mcp-app.js";

const SCREENS_REFUSAL = JSON.stringify({
  status: "credit_required",
  reason: "add_card",
  message: "You've used your free $10. Add a card and $10 of credit to keep going.",
});

function declaredFor(text: string): DeclaredBody {
  const declared = parseToolResult(text).declared;
  expect(declared).toBeDefined();
  return declared!;
}

describe("a refused screen build paints credit wording", () => {
  it("renders Add credit, never an upgrade head or the parcel head", () => {
    const html = declaredLineHtml(declaredFor(SCREENS_REFUSAL));
    expect(html).toContain(`<b>${ADD_CREDIT}</b>`);
    expect(html).not.toContain(OPEN_THE_LOOKUP);
    expect(html).not.toContain(NOT_RETURNED);
    expect(html).not.toMatch(/upgrade|studio|team|plan/i);
    expect(html).toContain("Add a card and $10 of credit");
  });

  it("every ledger refusal token paints Add credit", () => {
    for (const reason of ["add_card", "out_of_credit", "payment_failed", "monthly_cap"]) {
      const html = declaredLineHtml(declaredFor(JSON.stringify({ status: "credit_required", reason })));
      expect(html).toContain(`<b>${ADD_CREDIT}</b>`);
    }
  });

  it("a parcel-level credit_required still says to open the lookup", () => {
    const parcel = declaredLineHtml(
      declaredFor(JSON.stringify({ status: "credit_required", reason: "deep_report" })),
    );
    expect(parcel).toContain(`<b>${OPEN_THE_LOOKUP}</b>`);
    expect(parcel).not.toContain(ADD_CREDIT);
  });

  it("other declared bodies paint exactly as before", () => {
    const other = declaredLineHtml(
      declaredFor(JSON.stringify({ status: "error", reason: "not_found", upstreamStatus: 404 })),
    );
    expect(other).toBe(
      `<div class="miss" data-declared="error" data-reason="not_found"><b>${NOT_RETURNED}: ${refusalHeadline("not_found")}</b><span class="mono" data-upstream-status="404">upstream 404</span></div>`,
    );
  });

  it("the card strings carry no plan wording", () => {
    expect(ADD_CREDIT).toBe("Add credit");
    expect(OPEN_THE_LOOKUP).not.toMatch(/upgrade|plan/i);
  });
});

describe("the copy survives into the SERVED script", () => {
  it("both constants are emitted as vars in the served html", () => {
    const html = buildAppHtml();
    expect(html).toContain(`var ADD_CREDIT=${JSON.stringify(ADD_CREDIT)};`);
    expect(html).toContain(`var OPEN_THE_LOOKUP=${JSON.stringify(OPEN_THE_LOOKUP)};`);
    expect(html).toContain("function declaredLineHtml");
  });

  it("the contract check FAILS when the var is dropped (violate to prove it checks)", () => {
    const clean = buildAppHtml();
    expect(htmlContractViolations(clean)).not.toContain("declared_body_unbound");
    expect(htmlContractViolations(clean)).not.toContain("miss_copy_unbound");
    const noCopy = clean.replaceAll(ADD_CREDIT, "");
    expect(htmlContractViolations(noCopy)).toContain("miss_copy_unbound");
  });
});
