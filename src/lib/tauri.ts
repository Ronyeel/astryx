import { invoke, isTauri } from '@tauri-apps/api/core';

export interface AppInfo {
  appName: string;
  analysisCoreVersion: string;
  storageState: 'ready';
}

export function isDesktopRuntime(): boolean {
  return isTauri();
}

export function getAppInfo(): Promise<AppInfo> {
  return invoke<AppInfo>('app_info');
}
