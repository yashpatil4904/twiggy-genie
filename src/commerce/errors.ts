/** A business-rule rejection. The code is stable and safe to show to users and agents. */
export class CommerceError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
