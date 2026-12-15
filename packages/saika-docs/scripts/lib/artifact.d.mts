// SPDX-License-Identifier: MIT
// Types for the plain Node helpers in artifact.mjs, which node --test and seal-static.mjs run without a build.

export interface ArtifactEntry {
  file: string;
  bytes: number;
  sha256: string;
}

export declare const docsRoot: string;
export declare const qualityReports: Readonly<Record<'coverage' | 'lighthouse' | 'playwright' | 'storybook', string>>;
export declare function sha256(data: string | NodeJS.ArrayBufferView): string;
export declare function diagramAssetStem(source: string): string;
export declare function files(root: string, relative?: string, source?: boolean): Promise<string[]>;
export declare function sourceIdentity(): Promise<{ revision: string; sourceHash: string }>;
export declare function sourceEpoch(): number;
export declare function inventory(root: string, omit?: string[]): Promise<ArtifactEntry[]>;
export declare function verifyArtifact(root: string): Promise<{ files: ArtifactEntry[]; treeHash: string }>;
