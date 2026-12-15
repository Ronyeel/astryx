/**
 * Typed Tauri IPC adapters for hardened GitHub repository listing and cloning.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Project } from '@/lib/projects';

export interface GitHubRepo {
  fullName: string;
  owner: string;
  name: string;
  description: string | null;
  private: boolean;
  language: string | null;
  defaultBranch: string;
  updatedAt: string;
  htmlUrl: string;
}

export function listGitHubRepos(accessToken: string): Promise<GitHubRepo[]> {
  return invoke<GitHubRepo[]>('github_list_repos', { accessToken });
}

export function importGitHubRepo(repoUrl: string, accessToken?: string | null): Promise<Project> {
  return invoke<Project>('import_github_repo', {
    request: {
      repoUrl,
      accessToken: accessToken ?? null,
    },
  });
}
