/**
 * Deterministic EV Charging Lifecycle & Grid-Aware Coordinator Engine.
 * Single source of truth for vehicle states, charger occupancy, queue management,
 * delivered kWh, and policy-driven scheduling.
 *
 * Lifecycle States:
 *   1. APPROACHING -> follows entry road toward plaza apron
 *   2. QUEUED      -> waits in designated queue lane when bays or grid capacity are constrained
 *   3. ASSIGNED    -> coordinator locks compatible free charger & power schedule
 *   4. PARKING     -> follows smooth drive-aisle waypoints into assigned numbered bay
 *   5. CONNECTING  -> stationary in bay, attaches charging connector
 *   6. CHARGING    -> updates SoC %, delivered kWh, kW rate, ETA while parked
 *   7. COMPLETED   -> reaches target SoC, logs session completion
 *   8. DEPARTING   -> disconnects, frees charger, exits bay onto exit road and leaves scene
 */

import { CHARGING_BAYS, QUEUE_SLOTS, ROADS } from './cityLayout.js';

export const EV_STATES = {
  APPROACHING: 'APPROACHING',
  QUEUED: 'QUEUED',
  ASSIGNED: 'ASSIGNED',
  PARKING: 'PARKING',
  CONNECTING: 'CONNECTING',
  CHARGING: 'CHARGING',
  COMPLETED: 'COMPLETED',
  DEPARTING: 'DEPARTING',
};

const VEHICLE_VARIANTS = [
  { type: 'compact', color: '#475569', bodyLen: 1.65, bodyW: 0.92, bodyH: 0.44, cabLen: 0.94, cabH: 0.34, cabOffset: -0.08, batteryKwh: 52, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 75 },
  { type: 'sedan', color: '#cbd5e1', bodyLen: 1.92, bodyW: 0.96, bodyH: 0.42, cabLen: 1.02, cabH: 0.34, cabOffset: -0.06, batteryKwh: 68, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 150 },
  { type: 'suv', color: '#334155', bodyLen: 1.98, bodyW: 1.04, bodyH: 0.5, cabLen: 1.2, cabH: 0.4, cabOffset: -0.1, batteryKwh: 82, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 150 },
  { type: 'hatchback', color: '#2563eb', bodyLen: 1.72, bodyW: 0.94, bodyH: 0.44, cabLen: 1.04, cabH: 0.36, cabOffset: -0.14, batteryKwh: 58, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 100 },
  { type: 'delivery_van', color: '#e2e8f0', bodyLen: 2.15, bodyW: 1.04, bodyH: 0.68, cabLen: 0.62, cabH: 0.42, cabOffset: 0.55, batteryKwh: 90, compatibleConnectors: ['CCS2'], maxAcceptKw: 150 },
  { type: 'fleet_ev', color: '#15803d', bodyLen: 1.88, bodyW: 0.96, bodyH: 0.44, cabLen: 1.0, cabH: 0.35, cabOffset: -0.05, batteryKwh: 64, compatibleConnectors: ['CCS2', 'Type2'], maxAcceptKw: 110 },
];

function dist2D(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

function normalizeAngleDiff(target, current) {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function buildApproachPath() {
  return [
    { x: -23.0, z: ROADS.southMainZ + 0.78 },
    { x: -12.0, z: ROADS.southMainZ + 0.78 },
    { x: -7.0, z: ROADS.southMainZ + 0.78 },
    { x: -7.0, z: 7.4 },
  ];
}

function buildParkingPath(bay, vehicle) {
  const atAisle = Math.abs(vehicle.x + 7) < 0.4 && Math.abs(vehicle.z) <= 0.5;
  return [
    ...(atAisle ? [] : [{ x: -7.0, z: 0.0 }]),
    { x: bay.x, z: atAisle ? vehicle.z : 0 },
    { x: bay.x, z: bay.z },
  ];
}

function buildDeparturePath(bay) {
  return [
    { x: bay.x, z: 0.0 },
    { x: 7.4, z: 0.0 },
    { x: 7.4, z: ROADS.southMainZ + 0.78 },
    { x: 24.5, z: ROADS.southMainZ + 0.78 },
  ];
}

function createVehicle(seqNum, overrides = {}) {
  const variant = VEHICLE_VARIANTS[(seqNum - 1) % VEHICLE_VARIANTS.length];
  const initialSoc = overrides.socPct ?? (26 + ((seqNum * 11) % 32));
  const targetSoc = overrides.targetSocPct ?? 88;
  return {
    id: `EV-${100 + seqNum}`,
    variant: variant.type,
    spec: variant,
    connectorType: variant.compatibleConnectors[0],
    compatibleConnectors: variant.compatibleConnectors,
    maxAcceptKw: variant.maxAcceptKw,
    batteryCapacityKwh: variant.batteryKwh,
    socPct: initialSoc,
    targetSocPct: targetSoc,
    deliveredKwh: 0,
    chargingPowerKw: 0,
    etaMinutes: 0,
    assignedBayId: null,
    assignedChargerId: null,
    queueSlotIndex: null,
    state: EV_STATES.APPROACHING,
    stateReason: 'Inbound along Main Avenue',
    arrivalTimeLabel: overrides.arrivalTimeLabel || '00:00',
    x: -22.5,
    z: ROADS.southMainZ + 0.78,
    yaw: Math.PI / 2,
    speed: 3.4,
    waypoints: buildApproachPath(),
    waypointIdx: 0,
    phaseTimer: 0,
    sessionLoggedStart: false,
    sessionLoggedComplete: false,
    ...overrides,
  };
}

/**
 * Create initial deterministic simulation state with staggered active EVs so the plaza
 * opens populated across Approaching, Queued, Charging, and Departing lifecycle stages.
 */
export function createInitialSimulationState(startTimestamp = '', infrastructure = null) {
  const bays = infrastructure?.bays ?? CHARGING_BAYS;
  const chargers = bays.map((bay, idx) => ({
    ...bay,
    status: !infrastructure && idx === 7 ? 'unavailable' : 'available', // 1 maintenance bay demonstrates unavailable handling
    activeVehicleId: null,
    currentPowerKw: 0,
    deliveredKwh: 0,
    sessionProgressPct: 0,
    throttledReason: null,
  }));

  const timeShort = startTimestamp ? startTimestamp.slice(11, 16) : '08:00';
  const vehicles = [];
  if (infrastructure) {
    return { nextSeq: 1, vehicles, chargers, simElapsedHours: 0, coordinationDirective: null,
      wasThrottled: false, events: [], slotEnergy: new Map(), runId: crypto.randomUUID() };
  }


  // 4 vehicles already in active CHARGING / CONNECTING states in Bays 01, 02, 05, 07
  const seededBays = [
    { seq: 1, bayIdx: 0, soc: 68, delivered: 18.4, state: EV_STATES.CHARGING },
    { seq: 2, bayIdx: 1, soc: 52, delivered: 12.1, state: EV_STATES.CHARGING },
    { seq: 3, bayIdx: 4, soc: 74, delivered: 9.6, state: EV_STATES.CHARGING },
    { seq: 4, bayIdx: 6, soc: 41, delivered: 3.2, state: EV_STATES.CONNECTING },
  ];

  seededBays.forEach((sb) => {
    const bay = chargers[sb.bayIdx];
    const v = createVehicle(sb.seq, {
      socPct: sb.soc,
      deliveredKwh: sb.delivered,
      state: sb.state,
      assignedBayId: bay.bayId,
      assignedChargerId: bay.chargerId,
      x: bay.x,
      z: bay.z,
      yaw: bay.yaw,
      speed: 0,
      waypoints: [],
      waypointIdx: 0,
      phaseTimer: sb.state === EV_STATES.CONNECTING ? 0.8 : 0,
      arrivalTimeLabel: timeShort,
      stateReason:
        sb.state === EV_STATES.CHARGING
          ? `Charging at ${bay.chargerId} (${bay.ratedKw} kW)`
          : `Securing ${bay.connectorType} cable at ${bay.chargerId}`,
      sessionLoggedStart: sb.state === EV_STATES.CHARGING,
    });
    bay.status = 'occupied';
    bay.activeVehicleId = v.id;
    vehicles.push(v);
  });

  // 2 vehicles APPROACHING cleanly staggered on Main Avenue
  vehicles.push(
    createVehicle(5, {
      x: -16.0,
      z: ROADS.southMainZ + 0.78,
      yaw: Math.PI / 2,
      waypointIdx: 1,
      arrivalTimeLabel: timeShort,
    }),
    createVehicle(6, {
      x: -22.0,
      z: ROADS.southMainZ + 0.78,
      yaw: Math.PI / 2,
      waypointIdx: 0,
      arrivalTimeLabel: timeShort,
    })
  );

  // 1 vehicle QUEUED at QUEUE-01 waiting for coordination / slot
  vehicles.push(
    createVehicle(7, {
      state: EV_STATES.QUEUED,
      queueSlotIndex: 0,
      x: QUEUE_SLOTS[0].x,
      z: QUEUE_SLOTS[0].z,
      yaw: QUEUE_SLOTS[0].yaw,
      speed: 0,
      waypoints: [],
      arrivalTimeLabel: timeShort,
      stateReason: 'Waiting in queue for next scheduled dispatch slot',
    })
  );

  return {
    nextSeq: 8,
    simElapsedHours: 0,
    vehicles,
    chargers,
    coordinationDirective: null,
    coordinatorExplanation:
      'Coordinator balances active chargers inside the available grid headroom using site policies.',
    wasThrottled: false,
    events: [],
  };
}

/**
 * Apply a validated coordination schedule from /api/negotiate onto the simulation.
 */
export function applyCoordinationSchedule(simState, negotiationResult) {
  if (!negotiationResult || !negotiationResult.validation?.passed) {
    return simState;
  }

  const schedule = negotiationResult.schedule || [];
  const totalAllocated = Number(negotiationResult.coordinator_decision?.total_allocated_kwh || 0);
  const totalRequested = Math.max(1, Number(negotiationResult.coordinator_decision?.total_requested_kwh || 1));
  const allocationRatio = Math.min(1, totalAllocated / totalRequested);

  const preferredPolicy = schedule[0]?.policy || 'green_first';

  simState.coordinationDirective = {
    id: negotiationResult.id,
    mode: negotiationResult.mode,
    allocationRatio,
    slotTotalsKwh: negotiationResult.coordinator_decision?.slot_totals_kwh,
    preferredPolicy,
    deferredSites: schedule.filter((s) => s.deferred_kwh > 0).map((s) => s.node_id),
    clearedAt: negotiationResult.timestamp,
  };
  simState.coordinatorExplanation = negotiationResult.explanation;
  return simState;
}

/**
 * Advance the entire EV lifecycle state machine deterministically by `dtSeconds` (real frame delta).
 * When paused (`!isPlaying`), callers do not invoke this function, guaranteeing everything stops cleanly.
 */
export function stepEvSimulation(simState, dtSeconds, context) {
  const {
    speedMultiplier = 1,
    gridCapacityKw = 220,
    buildingLoadKw = 100,
    timestampLabel = '00:00',
    timestamp = '',
    requireAuthorization = false,
    dominantPolicy = 'green_first',
    scenarioMode = 'simulated_ev',
    onEvent: emitEvent = null,
  } = context;

  const onEvent = emitEvent && ((event) => emitEvent({
    ...event,
    ...(simState.runId && event.vehicleId ? {
      runId: simState.runId, sessionId: `${simState.runId}:${event.vehicleId}`,
      simulatedTimestamp: timestamp || event.simulatedTimestamp,
    } : {}),
  }));

  if (scenarioMode === 'data_only' || dtSeconds <= 0) {
    return computeOperationalSummary(simState, gridCapacityKw, buildingLoadKw, scenarioMode);
  }

  // At 1x speed: 1 real second = 1.2 simulated minutes (0.02 sim hours) so charging is observable live
  const simDeltaSec = Math.min(dtSeconds, 0.05) * speedMultiplier;
  const simDeltaHours = simDeltaSec * 0.02;
  const moveDt = Math.min(dtSeconds, 0.05) * Math.min(speedMultiplier, 8);
  simState.simElapsedHours += simDeltaHours;

  const chargers = simState.chargers;
  const vehicles = simState.vehicles;

  const directive = simState.coordinationDirective;
  const effectivePolicy = directive?.preferredPolicy || dominantPolicy;
  const directiveRatio = directive?.allocationRatio ?? 1.0;

  // Compute remaining grid headroom available for EV charging
  const gridHeadroomKw = Math.max(0, gridCapacityKw - buildingLoadKw);
  const scheduledKw = directive?.slotTotalsKwh
    ? directive.slotTotalsKwh[timestampLabel] ?? 0
    : requireAuthorization ? 0 : gridHeadroomKw;
  const slotKey = timestamp ? timestamp.slice(0, 13) : '';
  const spent = slotKey ? simState.slotEnergy?.get(slotKey) ?? 0 : 0;
  const budgetKw = slotKey && directive ? Math.max(0, scheduledKw - spent) / simDeltaHours : scheduledKw;
  const availableGridKw = Math.min(gridHeadroomKw, scheduledKw, budgetKw);
  const waitReason = !directive && requireAuthorization ? 'Run agent negotiation to authorize charging'
    : scheduledKw <= 0 ? 'No approved allocation in this hour'
    : budgetKw <= 0 ? 'Approved energy for this hour has been delivered'
    : gridHeadroomKw <= 0 ? 'Waiting for available grid power' : 'Waiting for a compatible free charging bay';
  const chargingVehicles = vehicles.filter((v) => v.state === EV_STATES.CHARGING);

  // Compute desired power sum bounded by charger rating, vehicle limit, and active policy
  let rawDemandKw = 0;
  chargingVehicles.forEach((v) => {
    const chg = chargers.find((c) => c.chargerId === v.assignedChargerId);
    const rated = Math.min(chg ? chg.ratedKw : 50, v.maxAcceptKw || 150);
    const policyCap =
      effectivePolicy === 'battery_preserving'
        ? Math.min(rated, 35)
        : effectivePolicy === 'cost_first'
          ? Math.min(rated, rated * Math.max(0.75, directiveRatio))
          : rated;
    rawDemandKw += policyCap;
  });

  const throttleFactor =
    rawDemandKw > availableGridKw ? availableGridKw / rawDemandKw : 1.0;

  const isThrottledNow = throttleFactor < 0.96;
  if (isThrottledNow && !simState.wasThrottled && onEvent) {
    onEvent({
      type: 'SCHEDULE_ADJUSTED',
      availableGridKw: Number(availableGridKw.toFixed(1)),
      throttlePct: Math.round(throttleFactor * 100),
      timestamp: timestampLabel,
    });
  }
  simState.wasThrottled = isThrottledNow;

  // 1. Update ASSIGNED / CONNECTING / CHARGING / COMPLETED vehicles & charger outputs
  vehicles.forEach((v) => {
    const chg = v.assignedChargerId
      ? chargers.find((c) => c.chargerId === v.assignedChargerId)
      : null;

    if (v.state === EV_STATES.ASSIGNED) {
      v.phaseTimer += simDeltaSec;
      v.speed = 0;
      if (v.phaseTimer >= 0.45) {
        v.phaseTimer = 0;
        v.state = EV_STATES.PARKING;
        v.stateReason = `Routing to ${v.assignedBayId} (${v.assignedChargerId})`;
      }
      return;
    }

    if (v.state === EV_STATES.CONNECTING) {
      v.phaseTimer += simDeltaSec;
      v.chargingPowerKw = 0;
      if (availableGridKw <= 0) {
        v.stateReason = waitReason;
        return;
      }
      if (v.phaseTimer >= 1.5) {
        v.state = EV_STATES.CHARGING;
        v.phaseTimer = 0;
        const baseRate =
          effectivePolicy === 'battery_preserving'
            ? Math.min(chg ? chg.ratedKw : 50, 35, v.maxAcceptKw || 150)
            : Math.min(chg ? chg.ratedKw : 50, v.maxAcceptKw || 150);
        const initialKw = Number(Math.min(availableGridKw, baseRate * throttleFactor).toFixed(1));
        v.stateReason = `Charging at ${initialKw} kW`;
        if (!v.sessionLoggedStart && onEvent) {
          v.sessionLoggedStart = true;
          onEvent({
            type: 'CHARGING_SESSION_STARTED',
            vehicleId: v.id,
            chargerId: v.assignedChargerId,
            bayId: v.assignedBayId,
            deliveredKwh: v.deliveredKwh,
            powerKw: initialKw,
            policy: effectivePolicy,
            negotiationId: directive?.id,
            timestamp: timestampLabel,
          });
        }
      }
      return;
    }

    if (v.state === EV_STATES.CHARGING && chg) {
      const ceiling = Math.min(chg.ratedKw, v.maxAcceptKw || 150);
      const baseRate =
        effectivePolicy === 'battery_preserving'
          ? Math.min(ceiling, 35)
          : effectivePolicy === 'cost_first'
            ? Math.min(ceiling, ceiling * Math.max(0.75, directiveRatio))
            : ceiling;
      const actualKw = baseRate * throttleFactor;
      v.chargingPowerKw = actualKw;

      const energyToTarget = ((v.targetSocPct - v.socPct) / 100) * v.batteryCapacityKwh;
      const addedKwh = Math.min(energyToTarget, actualKw * simDeltaHours);
      v.deliveredKwh += addedKwh;
      v.negotiationId = addedKwh > 0 && directive ? directive.id : v.negotiationId;
      if (simState.runId && addedKwh > 0 && Math.floor(v.deliveredKwh) > Math.floor(v.deliveredKwh - addedKwh)) {
        onEvent?.({ type: 'CHARGING_PROGRESS', vehicleId: v.id, chargerId: v.assignedChargerId,
          bayId: v.assignedBayId, deliveredKwh: v.deliveredKwh, negotiationId: v.negotiationId });
      }
      if (slotKey && addedKwh > 0) {
        simState.slotEnergy ??= new Map();
        simState.slotEnergy.set(slotKey, (simState.slotEnergy.get(slotKey) ?? 0) + addedKwh);
      }
      v.socPct = addedKwh === energyToTarget
        ? v.targetSocPct
        : v.socPct + (addedKwh / v.batteryCapacityKwh) * 100;

      const remainingKwh = energyToTarget - addedKwh;
      v.etaMinutes = actualKw > 0 ? Math.max(1, Math.round((remainingKwh / actualKw) * 60)) : 0;

      chg.currentPowerKw = actualKw;
      chg.deliveredKwh = v.deliveredKwh;
      chg.sessionProgressPct = Math.min(100, Math.round((v.socPct / v.targetSocPct) * 100));
      chg.throttledReason =
        throttleFactor < 0.96
          ? `Throttled to ${Math.round(throttleFactor * 100)}% under grid limit`
          : null;

      v.stateReason =
        availableGridKw <= 0 ? waitReason : throttleFactor < 0.96
          ? `Charging (${actualKw.toFixed(1)} kW · grid-throttled)`
          : `Charging at ${actualKw.toFixed(1)} kW (${effectivePolicy.replace('_', ' ')})`;

      if (v.socPct >= v.targetSocPct) {
        v.socPct = v.targetSocPct;
        v.state = EV_STATES.COMPLETED;
        v.chargingPowerKw = 0;
        v.etaMinutes = 0;
        v.phaseTimer = 0;
        v.stateReason = `Target ${v.targetSocPct}% reached (${v.deliveredKwh.toFixed(1)} kWh delivered)`;
        chg.currentPowerKw = 0;
        chg.sessionProgressPct = 100;

        if (!v.sessionLoggedComplete && onEvent) {
          v.sessionLoggedComplete = true;
          onEvent({
            type: 'CHARGING_SESSION_COMPLETED',
            sessionId: simState.runId ? `${simState.runId}:${v.id}` : undefined,
            negotiationId: v.negotiationId,
            simulatedTimestamp: timestamp || timestampLabel,
            vehicleId: v.id,
            chargerId: v.assignedChargerId,
            bayId: v.assignedBayId,
            deliveredKwh: v.deliveredKwh,
            powerKw: actualKw,
            policy: effectivePolicy,
            timestamp: timestampLabel,
          });
        }
      }
      return;
    }

    if (v.state === EV_STATES.COMPLETED) {
      v.phaseTimer += simDeltaSec;
      if (v.phaseTimer >= 1.8) {
        const bayObj = chargers.find((b) => b.bayId === v.assignedBayId);
        if (chg) {
          chg.status = 'available';
          chg.activeVehicleId = null;
          onEvent?.({ type: 'BAY_RELEASED', vehicleId: v.id, bayId: chg.bayId, chargerId: chg.chargerId });
          chg.currentPowerKw = 0;
          chg.deliveredKwh = 0;
          chg.sessionProgressPct = 0;
          chg.throttledReason = null;
        }
        v.assignedBayId = null;
        v.assignedChargerId = null;
        v.state = EV_STATES.DEPARTING;
        v.stateReason = 'Disconnecting and exiting plaza';
        v.waypoints = bayObj ? buildDeparturePath(bayObj) : [{ x: 24.5, z: ROADS.southMainZ + 0.78 }];
        v.waypointIdx = 0;
      }
    }
  });

  // 2. Coordinator assignment: check QUEUED vehicles first (FIFO), then APPROACHING vehicles at gate
  const queuedList = vehicles
    .filter((v) => v.state === EV_STATES.QUEUED)
    .sort((a, b) => (a.queueSlotIndex ?? 99) - (b.queueSlotIndex ?? 99));

  const tryAssignVehicle = (v) => {
    const currentChargingKw = chargers.reduce((s, c) => s + (c.currentPowerKw || 0), 0);
    if (availableGridKw <= 0 || currentChargingKw > availableGridKw * 1.05) {
      return false;
    }

    const freeCharger = chargers.find(
      (c) =>
        c.status === 'available' &&
        !c.activeVehicleId &&
        v.compatibleConnectors.includes(c.connectorType) &&
        !vehicles.some((o) => o.state === EV_STATES.DEPARTING && dist2D(o.x, o.z, c.x, c.z) < 2.4)
    );
    if (!freeCharger) return false;

    freeCharger.status = 'occupied';
    freeCharger.activeVehicleId = v.id;
    freeCharger.deliveredKwh = 0;
    freeCharger.sessionProgressPct = 0;

    v.assignedBayId = freeCharger.bayId;
    v.assignedChargerId = freeCharger.chargerId;
    v.queueSlotIndex = null;
    v.state = EV_STATES.ASSIGNED;
    v.phaseTimer = 0;
    v.waypoints = buildParkingPath(freeCharger, v);
    v.waypointIdx = 0;
    v.stateReason = `Coordinator assigned ${freeCharger.chargerId} (${freeCharger.bayId})`;

    if (onEvent) {
      onEvent({
        type: 'CHARGER_ASSIGNED',
        vehicleId: v.id,
        chargerId: freeCharger.chargerId,
        bayId: freeCharger.bayId,
        negotiationId: directive?.id,
        ratedKw: freeCharger.ratedKw,
        timestamp: timestampLabel,
      });
    }
    return true;
  };

  queuedList.forEach((qv) => {
    if (!tryAssignVehicle(qv)) qv.stateReason = waitReason;
  });

  // Re-compact remaining queued vehicles to front queue slots
  const remainingQueued = vehicles
    .filter((v) => v.state === EV_STATES.QUEUED)
    .sort((a, b) => (a.queueSlotIndex ?? 99) - (b.queueSlotIndex ?? 99));
  remainingQueued.forEach((qv, idx) => {
    const slot = QUEUE_SLOTS[idx];
    if (slot) {
      qv.queueSlotIndex = idx;
      qv.waypoints = [{ x: slot.x, z: slot.z }];
      qv.waypointIdx = 0;
    }
  });

  // 3. Move vehicles along waypoints with longitudinal headway separation
  vehicles.forEach((v, idx) => {
    if (
      v.state !== EV_STATES.APPROACHING &&
      v.state !== EV_STATES.PARKING &&
      v.state !== EV_STATES.DEPARTING &&
      !(v.state === EV_STATES.QUEUED && v.waypoints.length > 0)
    ) {
      v.speed = 0;
      return;
    }

    const wp = v.waypoints[v.waypointIdx];
    if (!wp) return;

    const dx = wp.x - v.x;
    const dz = wp.z - v.z;
    const d = Math.hypot(dx, dz);

    let blockedAhead = false;
    const dirX = d > 0.001 ? dx / d : Math.sin(v.yaw);
    const dirZ = d > 0.001 ? dz / d : Math.cos(v.yaw);

    for (let j = 0; j < vehicles.length; j += 1) {
      if (j === idx) continue;
      const other = vehicles[j];
      if (other.state === EV_STATES.CHARGING || other.state === EV_STATES.CONNECTING) continue;
      const ox = other.x - v.x;
      const oz = other.z - v.z;
      const sep = Math.hypot(ox, oz);
      if (sep < 2.65) {
        const dot = ox * dirX + oz * dirZ;
        if (dot > 0.45) {
          blockedAhead = true;
          break;
        }
      }
    }

    const cruiseSpeed = v.state === EV_STATES.PARKING ? 2.6 : 3.8;
    const targetSpeed = blockedAhead ? 0 : cruiseSpeed;
    v.speed += (targetSpeed - v.speed) * Math.min(1, moveDt * 8);

    if (d <= 0.14) {
      v.x = wp.x;
      v.z = wp.z;
      if (v.waypointIdx < v.waypoints.length - 1) {
        v.waypointIdx += 1;
      } else {
        if (v.state === EV_STATES.APPROACHING) {
          const assigned = tryAssignVehicle(v);
          if (!assigned) {
            const occupiedQueueCount = vehicles.filter((o) => o.state === EV_STATES.QUEUED).length;
            if (occupiedQueueCount >= QUEUE_SLOTS.length) {
              v.speed = 0;
              v.stateReason = waitReason;
              return;
            }
            const slotIdx = occupiedQueueCount;
            const slot = QUEUE_SLOTS[slotIdx];
            v.state = EV_STATES.QUEUED;
            v.queueSlotIndex = slotIdx;
            v.waypoints = [{ x: slot.x, z: slot.z }];
            v.waypointIdx = 0;
            v.stateReason = waitReason;
          }
        } else if (v.state === EV_STATES.PARKING) {
          const bayObj = chargers.find((b) => b.bayId === v.assignedBayId);
          v.yaw = bayObj ? bayObj.yaw : v.yaw;
          v.speed = 0;
          v.state = EV_STATES.CONNECTING;
          onEvent?.({ type: 'VEHICLE_PARKED', vehicleId: v.id, bayId: v.assignedBayId });
          v.phaseTimer = 0;
          v.stateReason = `Connecting ${v.connectorType} cable at ${v.assignedChargerId}`;
        } else if (v.state === EV_STATES.QUEUED) {
          v.yaw = Math.PI;
          v.speed = 0;
          v.waypoints = [];
        } else if (v.state === EV_STATES.DEPARTING) {
          v.state = 'EXITED';
        }
      }
    } else if (v.speed > 0.01) {
      const stepDist = Math.min(d, v.speed * moveDt);
      v.x += (dx / d) * stepDist;
      v.z += (dz / d) * stepDist;
      const targetYaw = Math.atan2(dx, dz);
      v.yaw += normalizeAngleDiff(targetYaw, v.yaw) * Math.min(1, moveDt * 10);
    }
  });

  // 4. Remove exited vehicles and spawn new approaching EV when fleet count < 7
  for (let i = simState.vehicles.length - 1; i >= 0; i -= 1) {
    if (simState.vehicles[i].state === 'EXITED') {
      simState.vehicles.splice(i, 1);
    }
  }

  const entryClear = !simState.vehicles.some((v) => dist2D(v.x, v.z, -23.0, ROADS.southMainZ + 0.78) < 4.5);
  if (chargers.length && simState.vehicles.length < Math.max(7, chargers.length + QUEUE_SLOTS.length) && entryClear) {
    const newEv = createVehicle(simState.nextSeq, {
      arrivalTimeLabel: timestampLabel,
    });
    simState.nextSeq += 1;
    simState.vehicles.push(newEv);
    if (onEvent) {
      onEvent({
        type: 'VEHICLE_ARRIVED',
        vehicleId: newEv.id,
        variant: newEv.variant,
        timestamp: timestampLabel,
      });
    }
  }

  return computeOperationalSummary(simState, gridCapacityKw, buildingLoadKw, scenarioMode);
}

export function computeOperationalSummary(
  simState,
  gridCapacityKw = 220,
  buildingLoadKw = 100,
  scenarioMode = 'simulated_ev'
) {
  const chargers = simState.chargers;
  const vehicles = simState.vehicles;

  if (scenarioMode === 'data_only') {
    const totalDemandKw = Number(buildingLoadKw.toFixed(1));
    return {
      activeSessions: 0,
      queuedCount: 0,
      chargingDemandKw: 0,
      availableGridKw: Number(Math.max(0, gridCapacityKw - totalDemandKw).toFixed(1)),
      availableBays: 0,
      totalBays: 0,
      totalDemandKw,
      utilizationPct: Math.min(130, Math.round((totalDemandKw / Math.max(1, gridCapacityKw)) * 100)),
      throttledCount: 0,
    };
  }

  const activeSessions = vehicles.filter(
    (v) => v.state === EV_STATES.CHARGING || v.state === EV_STATES.CONNECTING
  ).length;
  const queuedCount = vehicles.filter((v) => v.state === EV_STATES.QUEUED).length;
  const chargingDemandKw = Number(
    chargers.reduce((sum, c) => sum + (c.currentPowerKw || 0), 0).toFixed(1)
  );
  const availableBays = chargers.filter((c) => c.status === 'available').length;
  const totalDemandKw = Number((chargingDemandKw + buildingLoadKw).toFixed(1));
  const availableGridKw = Number(Math.max(0, gridCapacityKw - totalDemandKw).toFixed(1));
  const utilizationPct = Math.min(130, Math.round((totalDemandKw / Math.max(1, gridCapacityKw)) * 100));
  const throttledCount = chargers.filter((c) => Boolean(c.throttledReason)).length;

  return {
    activeSessions,
    queuedCount,
    chargingDemandKw,
    availableGridKw,
    availableBays,
    totalBays: chargers.length,
    totalDemandKw,
    utilizationPct,
    throttledCount,
  };
}
