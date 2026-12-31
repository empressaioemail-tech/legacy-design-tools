/**
 * P-118 — the Help widget's system prompt. Pure content assertions, no DB,
 * no network: the honesty discipline and the "adapt, never paste" rule are
 * properties of the STRING itself, so they're testable directly.
 */

import { describe, expect, it } from "vitest";
import { PE_HELP_WIDGET_SYSTEM_PROMPT } from "../peHelpWidgetPrompt";

describe("P-118: Help widget system prompt — honesty discipline", () => {
  it("never claims to be a valuation tool", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/valuation tool/i);
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/deliberately is not one/i);
  });

  it("instructs an honest 'I don't have that' rather than a guess", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/don't have that information|say plainly that you don't have/i);
  });

  it("refuses to assert coverage for a specific place", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/never claim or imply coverage/i);
  });

  it("never claims a citation or confidence mechanism this widget doesn't have", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/never fabricate a citation/i);
  });

  it("scopes itself away from property-specific questions and points at the map and the connector", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/you have no access to any parcel/i);
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/Claude or Grok/i);
  });
});

describe("P-118: Help widget system prompt — the competitor rule is adapted, not pasted", () => {
  it("carries the BEHAVIOR (never name a competitor) as an instruction to the assistant", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/never name, criticize, or compare/i);
  });

  it("does NOT paste the source doc's literal meta-instruction verbatim", () => {
    // The FAQ master's actual line is a parenthetical aimed at a human rep:
    // "(Reminder: never attack a competitor by name in customer material...)"
    // That sentence is a rule ABOUT the assistant's behavior, not something
    // the assistant should ever say aloud — so it must not appear in the
    // prompt as quoted/spoken text.
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).not.toMatch(/Reminder: never attack a competitor by name/i);
  });

  it("does not paste the FAQ's raw Q&A heading format", () => {
    // The source doc is literally structured as "**Question?**\nAnswer."
    // Markdown Q&A headers. The adapted prompt is prose instruction, not a
    // pasted FAQ — bold-question markdown should not survive the adaptation.
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).not.toMatch(/\*\*"I already have/);
  });
});

describe("P-118: Help widget system prompt — pricing facts are exact, not paraphrased away", () => {
  it("carries the real credit prices and billing shape", () => {
    const P = PE_HELP_WIDGET_SYSTEM_PROMPT;
    expect(P).toMatch(/1 credit = 1 cent/);
    // The free starter credit is a runtime setting: the prompt states no amount for it.
    expect(P).toMatch(/free starter credit, once per person; never say how much/);
    expect(P).toMatch(/no cash value, and cannot be refunded or cashed out/);
    expect(P).not.toMatch(/\$10 of credit|free \$10|\$10 is free/);
    expect(P).toMatch(/Feasibility study: 1,000/);
    expect(P).toMatch(/Flood and Drainage study: 700/);
    expect(P).toMatch(/Site plan with CAD: 700/);
    expect(P).toMatch(/Terrain export: 500/);
    expect(P).toMatch(/Property lookup[^\n]*100 credits/);
    expect(P).toMatch(/one bill a month/);
  });

  it("no longer sells plans, seats or the 30-day unlock", () => {
    const P = PE_HELP_WIDGET_SYSTEM_PROMPT;
    expect(P).not.toMatch(/\$49\/month|\$129\/month|\$299\/month|\$25 per additional seat|\$15 for 30 days/);
    expect(P).not.toMatch(/Included with Studio|Unlock to see|Studio or Team|subscription/);
  });

  it("never invents a sales-call path — the product is the demo", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/no sales team and no demo call/i);
  });

  it("keeps the funnel instruction — proactive next steps, not a passive FAQ box", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toMatch(/name the concrete next step/i);
  });
});

describe("Smart Site redesign R3: Help prompt follows the word list", () => {
  const P = PE_HELP_WIDGET_SYSTEM_PROMPT;

  it("says Feasibility is live, and no longer says it is not a live path", () => {
    expect(P).toMatch(/Feasibility is live/);
    expect(P).not.toMatch(/not live generate paths/i);
  });

  it("names the four reports exactly as the word list does", () => {
    expect(P).toMatch(/Flood and Drainage, Terrain, Feasibility and Site plan/);
    expect(P).not.toMatch(/X-ray/i);
    expect(P).not.toMatch(/AI chat/i);
    expect(P).not.toMatch(/dossier/i);
    expect(P).not.toMatch(/Feasibility Study|Flood & Drainage|Property Summary/);
  });

  it("coverage is Texas counties on record, never nationwide", () => {
    expect(P).toMatch(/Texas counties on record/);
    expect(P).not.toMatch(/nationwide/i);
    expect(P).not.toMatch(/onboarding pipeline/i);
  });

  it("uses Watching and Connect your AI (Works in Claude and Grok)", () => {
    expect(P).toMatch(/Watching/);
    expect(P).toMatch(/Watched properties/);
    expect(P).not.toMatch(/saved properties/i);
    expect(P).toMatch(/Connect your AI/);
    expect(P).toMatch(/Works in Claude and Grok|works in Claude and Grok/);
    // Board wording: the thing you paste is the Connector link.
    expect(P).toMatch(/Connector link/);
    expect(P).not.toMatch(/Smart Site address/);
  });

  it("does not contradict Connect your AI by saying programmatic access is not self-serve", () => {
    expect(P).not.toMatch(/not self-serve|arranged conversation by conversation|consuming Smart Site programmatically/i);
  });

  it("uses the three honesty phrases and no retired ones", () => {
    expect(P).toMatch(/Not on record/);
    expect(P).toMatch(/Not available yet/);
        expect(P).not.toMatch(/not verified here|withheld|honest absence|modelled|being built|coming soon/i);
  });

  it("carries no P-number, Hauska or Smart Files in assistant-visible text", () => {
    expect(P).not.toMatch(/\bP-\d+|\bOPS-\d+|Hauska|Smart Files/);
  });
});
