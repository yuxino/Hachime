const PROJECT_LIST_RETURN_KEY = 'mofuProjectListReturnTo';

type NavigationLocation = { pathname: string; search: string; state: unknown };

export function getProjectListReturnPath(state: unknown): string {
  const value = state && typeof state === 'object'
    ? Reflect.get(state, PROJECT_LIST_RETURN_KEY)
    : null;
  // Return context can only address the project list in this workspace.
  return typeof value === 'string' && !/[#\\\r\n]/.test(value)
    && (value === '/projects' || value.startsWith('/projects?'))
    ? value
    : '/projects';
}

export function getProjectNavigationState(location: NavigationLocation) {
  return {
    [PROJECT_LIST_RETURN_KEY]: location.pathname === '/projects'
      ? getProjectListReturnPath({ [PROJECT_LIST_RETURN_KEY]: `/projects${location.search}` })
      : getProjectListReturnPath(location.state),
  };
}
