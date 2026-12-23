// Local typings for the qrcode package, replacing @types/qrcode, whose canvas
// overloads need the browser's HTMLCanvasElement (the backend compiles without
// DOM typings). Only what panel calls is declared: the one caller is
// src/app/service/passport_service.ts (2FA QR code). When panel uses another
// qrcode function or passes the options argument, extend this declaration
// from qrcode's own documentation.
declare module "qrcode" {
  export function toDataURL(text: string): Promise<string>;
}
