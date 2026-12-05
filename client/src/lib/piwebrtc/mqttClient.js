/* mqttClient — signaling transport for the pi_webrtc camera: MQTT 5 over
   WebSocket (the Pi's MQTT broker, exposed through the tunnel).
   Vendored from PiCamera.js (rkretzschmann/webrtc-client, a fork of
   mazupo/client-sdk-js by TzuHuanTai), AGPL-3.0. See LICENSE.

   Topic scheme (matches current upstream pi_webrtc's MqttService):
     client → server:  <uid>/offer/<clientId>     (SDP offer)
     server → client:  <uid>/answer/<clientId>    (SDP answer)
     both directions:  <uid>/ice/<clientId>       (ICE candidates, shared)
   Subscriptions use no-local (nl) so a side never receives its own
   publishes on the shared ice topic. The broker connection is one-shot:
   it is dropped as soon as the peer connects (or on failure), because
   all further traffic is P2P. */

import mqtt from "mqtt";
import { generateUid } from "./rtcUtils";

export class MqttClient {
  constructor(options) {
    this.options = options;
    this.clientId = generateUid(23);
    this.client = undefined;
    this.subscribedFnMap = new Map();
    this.onConnect = null; // (this) => {}
  }

  connect = () => {
    this.client = mqtt.connect({
      host: this.options.mqttHost,
      port: this.options.mqttPort,
      path: this.options.mqttPath,
      clientId: this.clientId,
      username: this.options.mqttUsername,
      password: this.options.mqttPassword,
      protocol: this.options.mqttProtocol || "wss",
      keepalive: 20,
      protocolVersion: 5,
      clean: true,
      manualConnect: true,
      reconnectPeriod: 0,
    });
    this.client.on("connect", () => this.onConnect?.(this));
    this.client.on("message", (topic, message) => {
      const cb = this.subscribedFnMap.get(topic);
      cb?.(message.toString());
    });
    this.client.reconnect();
  };

  subscribe = (topic, callback) => {
    if (!this.client) return;
    const full = this._topic(topic);
    this.client.subscribe(full, { qos: 2, nl: true });
    this.subscribedFnMap.set(full, callback);
  };

  publish = (topic, message) => {
    if (!this.client) return;
    this.client.publish(this._topic(topic), message);
  };

  disconnect = () => {
    if (!this.client) return;
    this.client.removeAllListeners();
    this.client.end(true);
    this.client = undefined;
    this.subscribedFnMap.clear();
  };

  isConnected = () => this.client?.connected ?? false;

  _topic = topic => `${this.options.deviceUid}/${topic}/${this.clientId}`;
}
