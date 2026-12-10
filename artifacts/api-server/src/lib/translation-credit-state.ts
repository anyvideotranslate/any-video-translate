export type ReservationStatus =
  | "reserved"
  | "settling"
  | "settlement_uncertain"
  | "settlement_applied"
  | "cancel_requested"
  | "refund_pending"
  | "settled"
  | "released"
  | "cancelled";

export function reservationRetryAllowed(status: ReservationStatus): boolean {
  return status === "reserved";
}

export function releaseTargetStatus(
  status: ReservationStatus | undefined,
): ReservationStatus {
  if (!status || status === "reserved") return "released";
  if (status === "settling" || status === "settlement_uncertain") {
    return "cancel_requested";
  }
  if (status === "settlement_applied") return "refund_pending";
  return status;
}

export function startupRecoveryTarget(
  status: ReservationStatus,
): ReservationStatus {
  if (status === "reserved") return "released";
  if (status === "settling" || status === "settlement_uncertain") {
    return "cancel_requested";
  }
  if (status === "settlement_applied") return "refund_pending";
  return status;
}

export function workerGenerationChanged(
  currentGeneration: string | undefined,
  requestedGeneration: string,
): boolean {
  return currentGeneration !== requestedGeneration;
}

export function workerGenerationRequestIsStale(
  currentStartedAt: string | undefined,
  requestedStartedAt: string,
): boolean {
  return currentStartedAt !== undefined &&
    BigInt(currentStartedAt) > BigInt(requestedStartedAt);
}

export function recoverReservationForWorkerGeneration(
  status: ReservationStatus,
  reservationGeneration: string | null,
  activeGeneration: string,
): ReservationStatus {
  return reservationGeneration === activeGeneration
    ? status
    : startupRecoveryTarget(status);
}