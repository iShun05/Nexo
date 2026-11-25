export type FolderRequest = {
  destination: "downloads" | "documents" | "desktop" | "project";
  name: string;
};

const destinations = {
  descargas: "downloads",
  documentos: "documents",
  escritorio: "desktop",
  proyecto: "project",
} as const;

export function folderRequest(text: string): FolderRequest | null {
  // Only recognize a standalone user instruction with an explicit destination.
  const match = /^(?:oye[ ,]+)?(?:crea|creame|créame) una carpeta en (?:mi |el |la carpeta de )?(descargas|documentos|escritorio|proyecto) (?:que (?:se llame|ponga)|llamada|con el nombre) +(.+)$/iu.exec(
    text.trim().normalize("NFC"),
  );
  if (!match) return null;
  const name = match[2].trim();
  const quoted = /^["“«‘'`]([^"“”«»‘’'`]+)["”»’'`][.!]?$/u.exec(name);
  // Quoted names may include punctuation. Keep unquoted commands unambiguous.
  if (!quoted && !/^[\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+)*[.!]?$/u.test(name))
    return null;
  if (!quoted && /\b(?:y|luego|después|también|pero)\b/iu.test(name)) return null;
  return {
    destination: destinations[match[1].toLowerCase() as keyof typeof destinations],
    name: (quoted?.[1] ?? name.replace(/[.!]$/, "")).trim(),
  };
}
