export type ProjectDeleteResult = {
  project: string;
  deletedReleasePolicyCount: number;
  deletedBuildCount: number;
  deletedDomainBindingCount: number;
  deletedScriptConfigCount: number;
  deletedRuntimeConfigCount: number;
  deletedOssObjectCount: number;
};
