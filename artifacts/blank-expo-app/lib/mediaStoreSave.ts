import { requireOptionalNativeModule } from 'expo';

/** Resolves only after Android publishes the completed MediaStore entry. */
export async function mediaStoreSave(uri: string, name: string, mime: string): Promise<string> {
  const native = requireOptionalNativeModule<{
    saveFile(uri: string, name: string, mime: string): Promise<string>;
  }>('ShareDelivery');
  if (!native) throw new Error('Direct saving is not available in this app version. Please install the latest build.');
  try { return await native.saveFile(uri, name, mime); }
  catch {
    throw new Error('Could not save the file. Check your free space and try Download again. Your translation is still available.');
  }
}
