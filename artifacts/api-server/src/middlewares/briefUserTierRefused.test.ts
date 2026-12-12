import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { refuseUserTierBrief } from "./briefUserTierRefused";

function run(req: Partial<Request>) {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  const next = vi.fn();
  refuseUserTierBrief(req as Request, res as unknown as Response, next);
  return { res, next };
}

describe("POST /brief user-tier refusal", () => {
  it("refuses a signed-in user session with 403 and a plain reason", () => {
    const { res, next } = run({ brokerageAuth: { tier: "user" } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ error: "brief_not_available_to_user_sessions" });
  });

  it("passes a service-token caller", () => {
    const { res, next } = run({ brokerageServiceCaller: true });
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
  });

  it("passes an operator API key caller", () => {
    const { next } = run({ brokerageAuth: { tier: "operator" } });
    expect(next).toHaveBeenCalledOnce();
  });
});
