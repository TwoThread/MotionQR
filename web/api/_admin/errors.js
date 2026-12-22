// An error the client may see: a short code, never an internal message.
export class Refusal extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    Object.assign(this, { status, code, extra });
  }
}
export const invalid = (field, reason = "invalid") => new Refusal(400, "invalid", { field, reason });
export const forbidden = () => new Refusal(403, "forbidden");
export const missing = () => new Refusal(404, "not_found");
export const conflict = () => new Refusal(409, "conflict");
