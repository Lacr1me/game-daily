// Compatibility entry point. Preflight reads only the lower-level evidence modules,
// while state transitions call preflight before accepting or publishing a proof.
export {
  CONTENT_CANDIDATE_TARGETS, STATE_EVIDENCE_API_VERSION, archiveContentPath, operationPaths
} from './lib/operation-context.mjs';
export { acquireRunLease, assertRunLease, guardedMutation, releaseRunLease } from './lib/lease.mjs';
export {
  STEAM_DISCOVERY_FREEZE_EFFECTIVE_DATE, freezeSteamDiscovery, inspectSteamDiscovery
} from './lib/steam-freeze.mjs';
export {
  EVIDENCE_COMPLETE_SECTIONS, LEDGER_STATUSES, appendResearchLedger, assertGameDealCoverage,
  assertResearchComplete, assertRetainedSourceEvidence, mergeSourceAudits, readResearchLedger,
  researchCompleteness
} from './lib/ledger.mjs';
export { hasEditionDownload, inspectReadyArtifacts } from './lib/ready-artifacts.mjs';
export {
  EXIT_REASONS, assertReadyProof, cancelUncommittedPublication, checkpointRunState,
  correctUnpublishedIssue, createReadyProof, initializeRunState, inspectLocalArchive,
  queryRunState, reconcileRunState, updatePublicationState
} from './lib/run-state.mjs';
