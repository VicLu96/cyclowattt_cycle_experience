// Spike: one RTCPeerConnection per rider with two pre-negotiated data channels, non-trickle ICE.
export function createPeer(iceServers, forceRelay = false) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: forceRelay ? 'relay' : 'all' });
  const ctrl = pc.createDataChannel('ctrl', { negotiated: true, id: 0 });
  const state = pc.createDataChannel('state', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
  return { pc, ctrl, state };
}

function gathered(pc, timeoutMs) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(done, timeoutMs);
    function check() {
      if (pc.iceGatheringState === 'complete') done();
    }
    function done() {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export async function makeOffer({ pc }, timeoutMs = 3000) {
  await pc.setLocalDescription();
  await gathered(pc, timeoutMs);
  return pc.localDescription.sdp;
}

export async function acceptOffer({ pc }, sdp, timeoutMs = 3000) {
  await pc.setRemoteDescription({ type: 'offer', sdp });
  await pc.setLocalDescription();
  await gathered(pc, timeoutMs);
  return pc.localDescription.sdp;
}

export async function acceptAnswer({ pc }, sdp) {
  await pc.setRemoteDescription({ type: 'answer', sdp });
}

export function candidateSummary(sdp) {
  const count = (t) => (sdp.match(new RegExp(`typ ${t}`, 'g')) || []).length;
  return { host: count('host'), srflx: count('srflx'), relay: count('relay') };
}

export async function connectionInfo(pc) {
  const stats = await pc.getStats();
  const byId = new Map();
  stats.forEach((s) => byId.set(s.id, s));
  let pair;
  for (const s of byId.values()) if (s.type === 'transport' && s.selectedCandidatePairId) pair = byId.get(s.selectedCandidatePairId);
  if (!pair) for (const s of byId.values()) if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
  if (!pair) return null;
  const l = byId.get(pair.localCandidateId);
  const r = byId.get(pair.remoteCandidateId);
  return {
    local: l?.candidateType,
    remote: r?.candidateType,
    protocol: l?.protocol,
    relayProtocol: l?.relayProtocol ?? null,
    rttMs: pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
  };
}
