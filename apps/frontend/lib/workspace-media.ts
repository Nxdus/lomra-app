export const googlePicsModel = "google-workspace/google-pics";
export const googleVidsModel = "google-workspace/google-vids";
export const googleFlowModel = "google-workspace/google-flow";

export function workspaceMediaName(model: string) {
  if (model === googlePicsModel) return "Google Pics";
  if (model === googleVidsModel) return "Google Vids";
  if (model === googleFlowModel) return "Google Flow";
}
