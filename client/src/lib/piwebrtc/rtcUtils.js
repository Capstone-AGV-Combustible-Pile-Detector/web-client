/* rtcUtils — small helpers for the pi_webrtc client.
   Vendored from PiCamera.js (rkretzschmann/webrtc-client, a fork of
   mazupo/client-sdk-js by TzuHuanTai), AGPL-3.0. See LICENSE.
   Only the parts the dashboard uses are kept. */

/* 1-23 character id (MQTT client ids are capped at 23). */
export function generateUid(length) {
  if (length < 1 || length > 23) {
    throw new Error("Length must be between 1 and 23 characters.");
  }
  const timestamp = Date.now().toString(36);
  const randomLength = length - timestamp.length;
  const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = timestamp;
  for (let i = 0; i < randomLength; i++) {
    result += characters[Math.floor(Math.random() * characters.length)];
  }
  return result;
}
