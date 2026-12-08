/**
 * The user cancelled the native save.
 */
export class BlobSaveCancelledError extends Error {
  override name = 'BlobSaveCancelledError'
}

/**
 * The browser could not start or finish saving a Blob.
 */
export class BlobSaveError extends Error {
  override name = 'BlobSaveError'
}
