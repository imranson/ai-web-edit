export const ATTACHMENT_ACCEPT =
  ".pdf,.docx,.pptx,.xlsx,.xls,.csv,.tsv,.txt,.md,.html,.htm,.json,.xml,.epub,.msg,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tiff,.tif";
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export async function parseFile(file: File, signal: AbortSignal) {
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES)
    throw Error(`${file.name}: files must be between 1 byte and 10 MB.`);
  const response = await fetch(
    `/api/attachments?name=${encodeURIComponent(file.name)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
      signal,
    },
  );
  const result = await response.json();
  if (!response.ok)
    throw Error(result.error || `Unable to parse ${file.name}.`);
  if (typeof result.text !== "string" || !result.text.trim())
    throw Error(`No content extracted from ${file.name}.`);
  return { name: file.name, text: result.text as string };
}

export function isInsertableImage(file: File) {
  return ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
    file.type,
  );
}

export async function imageMarkup(file: File, maxBytes = MAX_ATTACHMENT_BYTES) {
  if (!isInsertableImage(file))
    throw Error("Choose a PNG, JPEG, WebP, or GIF image.");
  if (!file.size || file.size > maxBytes)
    throw Error(
      `Document images must be between 1 byte and ${maxBytes / 1024 / 1024} MB.`,
    );
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("Unable to read image."));
    reader.readAsDataURL(file);
  });
  const image = document.createElement("img");
  image.src = url;
  image.alt = file.name.replace(/\.[^.]+$/, "");
  image.style.maxWidth = "100%";
  image.style.height = "auto";
  return image.outerHTML;
}
