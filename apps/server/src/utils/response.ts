export function successResponse<T>(data: T, message = 'ok') {
  return {
    code: 0,
    message,
    data,
  };
}

export function errorResponse(message: string, code = 500, data: unknown = null) {
  return {
    code,
    message,
    data,
  };
}
