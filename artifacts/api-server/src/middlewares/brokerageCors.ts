import cors from "cors";

/**
 * CORS for the brokerage API. No browser origin is allowed; a request carrying
 * an Origin header is rejected (server-to-server callers omit Origin).
 */
export const brokerageCors = cors({
  origin(origin, callback) {
    if (!origin) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Hauska-Key",
    "X-Hauska-Install-Id",
  ],
  exposedHeaders: ["X-Hauska-Billable"],
});
