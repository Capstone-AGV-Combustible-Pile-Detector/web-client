/* piCamera — WebRTC client for the pi_webrtc camera server (the Pi's
   camera, streamed to the browser).
   Vendored from PiCamera.js (rkretzschmann/webrtc-client, a fork of
   mazupo/client-sdk-js by TzuHuanTai), AGPL-3.0. See LICENSE.

   Protocol (matches current upstream pi_webrtc's MqttService):
     1. MQTT over WebSocket: on connect, subscribe to <uid>/answer/<clientId>
        and <uid>/ice/<clientId>, then publish the SDP offer to
        <uid>/offer/<clientId>.
     2. The server answers on <uid>/answer/<clientId> and sends its ICE
        candidates on <uid>/ice/<clientId>; the client publishes its own
        candidates on the same shared <uid>/ice/<clientId> topic.
     3. Four pre-negotiated data channels (command / stream / _lossy /
        _reliable, ids 0–3) are declared in the offer, in the same order
        and with the same labels/ids the server declares, so the m-lines
        line up. The dashboard is a recvonly viewer and leaves them idle.
     4. The MQTT connection is dropped once the peer is connected.

   Adaptations from upstream (deliberate, dashboard-specific):
     - the "github.com/TzuHuanTai" watermark (live stream + snapshots)
       is removed;
     - no navigator.mediaDevices.getUserMedia — the browser never sends
       its microphone, so there is no permission prompt. Upstream sent
       the user's mic to the Pi (two-way intercom); here audio is
       recvonly (the Pi's audio, if any, plays through the video element);
     - attach(el) is replaced by an onStream(stream | null) callback so
       the dashboard can feed several <video> elements from one stream;
     - the track handler accumulates tracks instead of rebuilding the
       MediaStream per track event (upstream's rebuild is fragile when
       the server sends video + audio);
     - the data channels are declared but left idle: the dashboard only
       receives the video, and the Pi releases the camera via the
       supervisor's HTTP /stop and the TURN-credential TTL, not over the
       data channel. */

import { MqttClient } from "./mqttClient";

const MQTT_OFFER_TOPIC = "offer";
const MQTT_ANSWER_TOPIC = "answer";
const MQTT_ICE_TOPIC = "ice";
const DEFAULT_TIMEOUT = 10000;

/* The four negotiated data channels the server declares, in order. Labels
   and ids must match the device's RoleLabel/RoleId; the dashboard does not
   use them, but the offer must carry them for the SDP to line up. */
const DATA_CHANNELS = [
  { label: "command", id: 0, ordered: true },
  { label: "stream", id: 1, ordered: false },
  { label: "_lossy", id: 2, ordered: false, maxRetransmits: 0 },
  { label: "_reliable", id: 3, ordered: true },
];

export class PiCamera {
  onConnectionState = null; // (state: RTCPeerConnectionState) => {}
  onStream = null;          // (MediaStream | null) => {}
  onSnapshot = null;        // (base64DataUrl: string) => {}  — unused; kept for API stability
  onTimeout = null;         // () => {}  — peer not established in time

  constructor(options) {
    this.options = {
      mqttProtocol: "wss",
      mqttPath: "/cam",
      timeout: DEFAULT_TIMEOUT,
      isSpeakerOn: true,
      ...options,
    };
    this.mqttClient = undefined;
    this.rtcPeer = undefined;
    this.dataChannels = undefined;
    this.remoteStream = undefined;
    this.cacheIceList = [];
    this.rtcTimer = undefined;
  }

  connect = () => {
    this.mqttClient = new MqttClient(this.options);
    this.mqttClient.onConnect = async conn => {
      this.rtcPeer = await this.createPeer();
      conn.subscribe(MQTT_ANSWER_TOPIC, this.handleSdpMessage);
      conn.subscribe(MQTT_ICE_TOPIC, this.handleIceMessage);

      const offer = await this.rtcPeer.createOffer({});
      this.rtcPeer?.setLocalDescription(offer);
      conn.publish(MQTT_OFFER_TOPIC, JSON.stringify(offer));
    };
    this.mqttClient.connect();

    this.rtcTimer = setTimeout(() => {
      if (
        this.rtcPeer?.connectionState === "connected" ||
        this.rtcPeer?.connectionState === "closed"
      ) {
        return;
      }
      if (this.onTimeout) this.onTimeout();
      this.terminate();
    }, this.options.timeout);
  };

  terminate = () => {
    clearTimeout(this.rtcTimer);
    this.rtcTimer = undefined;

    if (this.dataChannels) {
      this.dataChannels.forEach(channel => {
        try {
          channel.close();
        } catch {}
      });
      this.dataChannels = undefined;
    }

    if (this.remoteStream) {
      this.remoteStream.getTracks().forEach(track => track.stop());
      this.remoteStream = undefined;
    }
    if (this.onStream) this.onStream(null);

    if (this.rtcPeer) {
      this.rtcPeer.close();
      this.rtcPeer = undefined;
    }

    if (this.mqttClient) {
      this.mqttClient.disconnect();
      this.mqttClient = undefined;
    }

    if (this.onConnectionState) this.onConnectionState("closed");
  };

  getStatus = () => (this.rtcPeer ? this.rtcPeer.connectionState : "new");

  /* Enable/disable the Pi's audio track (the video element's muted flag
     is the caller's business). */
  toggleSpeaker = (enabled = !this.options.isSpeakerOn) => {
    this.options.isSpeakerOn = enabled;
    this.remoteStream?.getAudioTracks().forEach(track => {
      track.enabled = enabled;
    });
  };

  getRtcConfig = () => {
    const config = {
      iceServers: [],
      iceCandidatePoolSize: 10,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    };
    if (this.options.stunUrls?.length) {
      config.iceServers.push({ urls: this.options.stunUrls });
    }
    if (this.options.turnUrl && this.options.turnUsername && this.options.turnPassword) {
      config.iceServers.push({
        urls: this.options.turnUrl,
        username: this.options.turnUsername,
        credential: this.options.turnPassword,
      });
    }
    return config;
  };

  createPeer = () => {
    const peer = new RTCPeerConnection(this.getRtcConfig());

    // Receive only: the Pi's camera (video) and, if the Pi publishes
    // audio, that too. No local tracks — no getUserMedia.
    peer.addTransceiver("video", { direction: "recvonly" });
    peer.addTransceiver("audio", { direction: "recvonly" });

    peer.addEventListener("track", e => {
      if (!this.remoteStream) this.remoteStream = new MediaStream();
      this.remoteStream.addTrack(e.track);
      if (e.track.kind === "audio") {
        e.track.enabled = this.options.isSpeakerOn ?? false;
      }
      if (this.onStream) this.onStream(this.remoteStream);
    });

    peer.addEventListener("icecandidate", e => {
      if (e.candidate && this.mqttClient?.isConnected()) {
        this.mqttClient.publish(MQTT_ICE_TOPIC, JSON.stringify(e.candidate));
      }
    });

    // Pre-negotiated data channels, declared in the same order and with
    // the same labels/ids as the server, so the offer's m-lines line up.
    // The dashboard is a recvonly viewer and leaves them idle.
    this.dataChannels = DATA_CHANNELS.map(spec => {
      const channel = peer.createDataChannel(spec.label, {
        negotiated: true,
        id: spec.id,
        ordered: spec.ordered,
        ...(spec.maxRetransmits !== undefined ? { maxRetransmits: spec.maxRetransmits } : {}),
      });
      channel.binaryType = "arraybuffer";
      return channel;
    });

    peer.addEventListener("connectionstatechange", () => {
      if (this.onConnectionState) this.onConnectionState(peer.connectionState);

      if (peer.connectionState === "connected" && this.mqttClient?.isConnected()) {
        // Signaling is done; the broker connection is one-shot.
        this.mqttClient.disconnect();
        this.mqttClient = undefined;
      } else if (peer.connectionState === "failed") {
        this.terminate();
      }
    });

    return peer;
  };

  handleSdpMessage = message => {
    const sdp = JSON.parse(message);
    this.rtcPeer?.setRemoteDescription(new RTCSessionDescription(sdp));
  };

  handleIceMessage = message => {
    const ice = JSON.parse(message);
    if (this.rtcPeer?.currentRemoteDescription) {
      this.rtcPeer.addIceCandidate(new RTCIceCandidate(ice));
      while (this.cacheIceList.length > 0) {
        this.rtcPeer.addIceCandidate(new RTCIceCandidate(this.cacheIceList.shift()));
      }
    } else {
      this.cacheIceList.push(ice);
    }
  };
}
