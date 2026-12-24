import { queryOptions } from '@tanstack/react-query';
import { request } from '../../utils/api';
import { type GateSettings, parseGateSettings } from './gate-brand';

export function gateSettingsOptions(project: string) {
  return queryOptions({
    queryKey: ['gate-brand', project],
    retry: false,
    gcTime: 0,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => parseGateSettings(await request<GateSettings>(
      '/releases/projects/' + encodeURIComponent(project) + '/gate-brand', { signal, redirect: 'error' },
    )),
  });
}
