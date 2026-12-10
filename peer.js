// एक सहभागीसँगको WebRTC जडान ("perfect negotiation" ढाँचा)।
// दुवै पक्षले अडियो र भिडियो transceiver सुरुमै बनाउँछन्, त्यसैले पछि क्यामेरा/स्क्रिन
// बदल्दा replaceTrack() ले नयाँ negotiation बिना काम गर्छ।

export class PeerLink {
  /**
   * @param {object} o
   * @param {string} o.id           टाढाको सहभागीको id
   * @param {boolean} o.initiator   पहिलो offer पठाउने पक्ष (नयाँ आउने)
   * @param {boolean} o.polite      offer टकराउँदा पछि हट्ने पक्ष
   * @param {RTCIceServer[]} o.iceServers
   * @param {(data:object)=>void} o.sendSignal
   * @param {(stream:MediaStream)=>void} o.onTrack
   * @param {(state:string)=>void} o.onState
   */
  constructor({ id, initiator, polite, iceServers, sendSignal, onTrack, onState }) {
    this.id = id;
    this.initiator = initiator;
    this.polite = polite;
    this.sendSignal = sendSignal;
    this.onTrack = onTrack;
    this.onState = onState;

    this.makingOffer = false;
    this.ignoreOffer = false;
    this.closed = false;
    this.remoteStream = new MediaStream();
    this.restartTimer = null;

    this.pc = new RTCPeerConnection({ iceServers });
    this.audioTx = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.videoTx = this.pc.addTransceiver('video', { direction: 'sendrecv' });

    this.pc.ontrack = ({ track }) => {
      if (!this.remoteStream.getTracks().includes(track)) this.remoteStream.addTrack(track);
      this.onTrack(this.remoteStream, track);
    };

    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.sendSignal({ candidate: candidate.toJSON() });
    };

    this.pc.onnegotiationneeded = async () => {
      // गैर-initiator ले पहिलो offer को लागि पर्खन्छ (टकराव घटाउन)
      if (!this.initiator && !this.pc.remoteDescription && this.pc.signalingState === 'stable') return;
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        this.sendSignal({ description: this.pc.localDescription });
      } catch (err) {
        console.error('offer बनाउन सकिएन', err);
      } finally {
        this.makingOffer = false;
      }
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      this.onState(state);
      clearTimeout(this.restartTimer);
      if (state === 'failed') {
        this.restartIce();
      } else if (state === 'disconnected') {
        // छोटो अवरोध आफैँ ठीक हुन सक्छ; ४ सेकेन्डमा नसुधिए ICE पुनः सुरु
        this.restartTimer = setTimeout(() => this.restartIce(), 4000);
      }
    };
  }

  restartIce() {
    if (this.closed) return;
    try {
      this.pc.restartIce();
    } catch (err) {
      console.error('ICE पुनः सुरु गर्न सकिएन', err);
    }
  }

  /** आउने संकेत ({description} वा {candidate}) सम्हाल्छ */
  async handleSignal({ description, candidate }) {
    if (this.closed) return;
    const pc = this.pc;
    try {
      if (description) {
        const collision =
          description.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;

        await pc.setRemoteDescription(description); // polite ले आफ्नो offer स्वतः rollback गर्छ
        if (description.type === 'offer') {
          await pc.setLocalDescription();
          this.sendSignal({ description: pc.localDescription });
        }
      } else if (candidate) {
        try {
          await pc.addIceCandidate(candidate);
        } catch (err) {
          if (!this.ignoreOffer) throw err;
        }
      }
    } catch (err) {
      console.error('संकेत सम्हाल्न सकिएन', err);
    }
  }

  /** पठाउने अडियो/भिडियो track राख्ने (null = पठाउन बन्द) */
  async setOutgoing({ audio, video }) {
    if (this.closed) return;
    if (audio !== undefined) await this.audioTx.sender.replaceTrack(audio || null);
    if (video !== undefined) await this.videoTx.sender.replaceTrack(video || null);
  }

  /** जडानको गुणस्तर: 'good' | 'fair' | 'poor' | null */
  async quality() {
    try {
      const stats = await this.pc.getStats();
      let rtt = null;
      let lossRatio = 0;
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime != null) {
          rtt = r.currentRoundTripTime * 1000;
        }
        if (r.type === 'inbound-rtp' && r.packetsReceived > 0) {
          lossRatio = Math.max(lossRatio, r.packetsLost / (r.packetsLost + r.packetsReceived));
        }
      });
      if (rtt === null) return null;
      if (rtt > 400 || lossRatio > 0.08) return 'poor';
      if (rtt > 200 || lossRatio > 0.03) return 'fair';
      return 'good';
    } catch {
      return null;
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.restartTimer);
    this.pc.onicecandidate = null;
    this.pc.ontrack = null;
    this.pc.onnegotiationneeded = null;
    this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}
