export const CODE_ATLAS_NAME = "Code Atlas";
export const CODE_ATLAS_APP_ID = "com.neanogroup.codeatlas";

export function isCodeAtlasPreview(version: string | undefined): boolean {
  return version?.endsWith("-pr.code-atlas") ?? false;
}
