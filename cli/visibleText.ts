// Text of the shared folder shown in a terminal before an approval (TOD-310): a control character
// could move the cursor and hide or rewrite lines, a direction mark could turn them around, and the
// user would approve a text they never saw. They are written out instead: ESC as \u001b.
// The agent does the same (printable, agent/todoom_agent.py).

// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

export const visibleText = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(HIDDEN, (c) => {
    const code = c.codePointAt(0)!.toString(16);
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
  });
