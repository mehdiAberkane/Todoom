/**
 * A refusal in both languages (TOD-256): the server and the command write French, and
 * the interface shows the one of its own language.
 */
export class BilingualError extends Error {
  constructor(
    message: string,
    readonly en: string,
  ) {
    super(message);
  }
}
