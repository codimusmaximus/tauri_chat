// THE extension manifest. Adding a workspace feature = one folder under
// src/extensions/ + one entry here; deleting the folder and the line must
// leave the app compiling (docs/WORKSPACE_PANEL.md).
//
// Extension code may import only @/workspace/types (the contract) plus pure
// utilities (@/lib/csv, @/lib/utils); all app state arrives via the `host`
// prop.

import type { WorkspaceExtension } from "@/workspace/types";

import { chatExtension } from "./chat";
import { fileViewerExtension } from "./file-viewer";
import { graphExtension } from "./graph";
import { htmlExtension } from "./html";
import { markdownExtension } from "./markdown";
import { mediaExtension } from "./media";
import { tableExtension } from "./table";

export const EXTENSIONS: WorkspaceExtension[] = [
  // Order is presentation order in "open as…"; selection is by bid score.
  tableExtension,
  chatExtension,
  markdownExtension,
  graphExtension,
  mediaExtension,
  htmlExtension,
  fileViewerExtension,
];
