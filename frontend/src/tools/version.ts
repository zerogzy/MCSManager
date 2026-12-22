export function hasVersionUpdate(oldVersion?: string, newVersion?: string) {
  if (!oldVersion || !newVersion) return true;

  const [oldMajor, oldMinor, _oldPatch] = oldVersion.split(".");
  const [newMajor, newMinor, _newPatch] = newVersion.split(".");

  return oldMajor !== newMajor || oldMinor !== newMinor;
}
