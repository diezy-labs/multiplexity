export interface GitRepoInfo {
  isRepo: boolean;
  branch?: string;
  commitHash?: string;
  commitMessage?: string;
  author?: string;
  date?: string;
  modifiedFilesCount?: number;
}
