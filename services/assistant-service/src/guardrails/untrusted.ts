/** Neutralizes delimiter markup before untrusted text is embedded in model prompts. */
export function escapeUntrustedData(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
