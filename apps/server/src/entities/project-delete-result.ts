export type ProjectDeleteResult = {
  project: string;
  isEnvironment?: boolean;
  deletedReleasePolicyCount: number;
  deletedBuildCount: number;
  deletedDomainBindingCount: number;
  deletedScriptConfigCount: number;
  deletedRuntimeConfigCount: number;
  deletedOssObjectCount: number;
};
