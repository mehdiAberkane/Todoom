// Reading a file picked or pasted in the page (browser only: kept apart from
// attachments.ts, which the todoom command also uses).

/** A file's content as base64, as the backend takes it. */
export function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
