/** Save a locally generated file without sending its contents elsewhere. */
export function downloadFile(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    const revoke = URL.revokeObjectURL.bind(URL);
    window.setTimeout(() => revoke(href), 1000);
  }
}
