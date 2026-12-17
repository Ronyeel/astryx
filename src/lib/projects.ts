import { invoke } from '@tauri-apps/api/core';

export interface Project {
  id: string;
  rootPath: string;
  canonicalPath: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
}

export function listProjects(): Promise<Project[]> {
  return invoke<Project[]>('list_projects');
}

export function addProject(selectedPath: string): Promise<Project> {
  return invoke<Project>('add_project', { selectedPath });
}

export function openProject(id: string): Promise<Project> {
  return invoke<Project>('open_project', { id });
}

export function removeProject(id: string): Promise<void> {
  return invoke<void>('remove_project', { id });
}

export function watchProject(projectId: string | null): Promise<void> {
  return invoke<void>('watch_project', { projectId });
}
