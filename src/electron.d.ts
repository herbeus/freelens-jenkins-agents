// Minimal types for the parts of Electron the main entry uses; Electron
// itself is provided by Freelens at runtime (see webpack externals).
declare module "electron" {
  export const safeStorage: {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
  };
  export const shell: {
    openExternal(url: string): Promise<void>;
  };
  // Referenced by the Freelens extension API typings.
  export type IpcMainEvent = unknown;
  export type IpcMainInvokeEvent = unknown;
}
declare namespace Electron {
  type IpcMainEvent = unknown;
  type IpcMainInvokeEvent = unknown;
}
