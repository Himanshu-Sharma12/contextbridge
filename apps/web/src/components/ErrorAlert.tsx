interface ErrorAlertProps {
  error: unknown;
}

export function ErrorAlert({ error }: ErrorAlertProps) {
  if (!error) return null;
  const message =
    error instanceof Error && error.message
      ? error.message
      : 'An unexpected error occurred while communicating with the server.';

  return (
    <div
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800"
    >
      {message}
    </div>
  );
}
