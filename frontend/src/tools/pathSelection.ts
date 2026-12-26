// A selection of files and folders, as relative paths with "/". A selected folder
// stands for everything below it, so no selected path lies below another one.

function isBelow(path: string, folder: string) {
  return folder === "" ? path !== "" : path.startsWith(`${folder}/`);
}

/** Whether a parent folder of the path is selected. */
export function isCovered(selection: readonly string[], path: string) {
  return selection.some((item) => isBelow(path, item));
}

/** Whether something below the folder is selected. */
export function isPartial(selection: readonly string[], folder: string) {
  return selection.some((item) => isBelow(item, folder));
}

export function select(selection: readonly string[], paths: readonly string[]): string[] {
  const added = paths.filter((path) => !selection.includes(path) && !isCovered(selection, path));
  return [...selection.filter((item) => !added.some((path) => isBelow(item, path))), ...added];
}

export function deselect(selection: readonly string[], paths: readonly string[]): string[] {
  return selection.filter((item) => !paths.includes(item));
}
