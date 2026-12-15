import React, { useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect, Fragment } from "react";
import { useNavigate, useLocation } from 'react-router-dom';
import { AgGridReact } from "ag-grid-react";
import { AllCommunityModule, ModuleRegistry, themeQuartz } from "ag-grid-community";

ModuleRegistry.registerModules([AllCommunityModule]);
import {
  getLibraryStatus, previewLibraryUpload, computeLibraryDiff, importLibrary,
  getCmTypes, getCmTypeBlocks, getCmTypeBlockPrefs, saveCmTypeBlockPrefs, patchVarDefault, patchVarValid, toggleBlockConditional,
  generateXML, generateXMLStream, getHistory,
  listProjects, getProject, saveProject, saveProjectAs, deleteProject, deleteProjectInstance, deleteProjectInstances,
  deleteCmType,
  getUnitTypes, getUnitType, createUnitType, updateUnitType, updateUnitTypeNameSeparator, deleteUnitType,
  getUnitTypeConnections, saveUnitTypeConnections, deleteUnitTypeConnection, getCmTypeVariablesForUnit,
  getUnitInstances, addUnitInstance, updateUnitInstance, deleteUnitInstance, expandUnitInstances,
  detectUnitInstanceConflicts, expandUnitInstancesWithResolution,
  listCompositeCmTypes, getCompositeCmType, createCompositeCmType, updateCompositeCmType, deleteCompositeCmType,
  getProjectConfig, saveProjectConfig, parseProjectXml,
  getUserProjectConfig, saveUserProjectConfig, parseUserProjectXml,
  addUserProjectDevice, updateUserProjectDevice, deleteUserProjectDevice,
  getValveCommands, saveValveCommands,
  getIoConnections, createIoConnection, updateIoConnection, deleteIoConnection,
  generateConnections, getConnectionIOs, exportSimit,
  listHwControllers,
  ingestIoRowsSplitByAs,
  getLatestIoImport, getIOHeaders,
  runReconciliation, getReconciliationInstances,
} from "./api.js";
import StepIOImport from "./StepIOImport.jsx";
import InstanceAuditLog from "./InstanceAuditLog.jsx";
import StepEphEmImport from "./StepEphEmImport.jsx";
import StepSfcImport from "./StepSfcImport.jsx";
import ReconciliationOverviewModal from "./ReconciliationOverviewModal.jsx";
import StepHWConfig from "./StepHWConfig.jsx";
import InstancesGrid from "./InstancesGrid.tsx";
import { queryGrid, getGridDistinct } from './api.js';
import SignalMappingModal from "./SignalMappingModal.jsx";
import ExportPreviewModal from "./ExportPreviewModal.jsx";
import UnitConnectionsEditor from "./UnitConnectionsEditor.jsx";
import LibraryImportReview from "./LibraryImportReview.jsx";
import LibraryAuditLog from "./LibraryAuditLog.jsx";
import LibraryExportImportPanel from "./LibraryExportImport.jsx";
import UnitTypeImportModal from "./UnitTypeImportModal.jsx";
import InstanceConflictModal from "./InstanceConflictModal.jsx";
import UnitTypeSpirograph from "./UnitTypeSpirograph.jsx";
import Spinner from "./Spinner.jsx";
import ProgressBar from "./ProgressBar.jsx";
import Sidebar from "./Sidebar.jsx";
import TitleBar from "./TitleBar.jsx";
import OwnerBanner from "./auth/OwnerBanner.jsx";
import { GlobalLoadingProvider } from "./LoadingContext.jsx";
import Nimbus from "./components/Nimbus/Nimbus";
import UserProjectConfigModal from "./UserProjectConfigModal.jsx";
import ValveSequenceEditor from "./ValveSequenceEditor.jsx";
import { validateSequence, parseStep } from "./valveSequence.js";
import { buildMatrixCsv, downloadCsv, parseMatrixCsv, readFileText } from "./matrixCsv.js";
import { ROUTE_TO_STEP, STEP_TO_ROUTE } from './routes.js';
import { SX_GRID_PARAMS } from './gridTheme';

const STEPS = ["Projects", "IO Import", "EPH/EM Import", "Library", "Unit Types", "Hierarchy", "Instances", "HW Config", "Generate", "SFC"];
const DEFAULT_ON_OPTIONAL = ["MV_Rate"];
const S88_TYPES = ["", "ProcessCell", "Unit", "EMOD"];

// Monotonic client-side id generator for new hierarchy folders.
let _folderClientCtr = 1;
const newFolderClientId = () => `cf${_folderClientCtr++}`;

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [step, setStep]               = useState(() => {
    // Get initial step from URL path, default to 0 if not found
    return ROUTE_TO_STEP[location.pathname] ?? 0;
  });
  const [sidebarExpanded, setSidebarExpanded] = useState(true); // UI only
  const [libStatus, setLibStatus]     = useState(null);   // { cm_count, last_loaded }
  const [cmTypes, setCmTypes]         = useState([]);      // from DB
  const [cmtProfiles, setProfiles]    = useState([]);      // { id, cmType, enabledBlocks }
  const [instances, setInstances]     = useState([]);
  const [savedProjectName, setSavedProjectName] = useState("");  // the container name
  const [projectListVersion, setProjectListVersion] = useState(0);  // bumped after each save so the Projects list refreshes
  const [userProjects, setUserProjects]         = useState([]);  // ["AS01","AS02"]
  const [hierarchy, setHierarchy]               = useState([]);  // [{id, parentId, name, s88Type, sortOrder, dbId?}]
  const [result, setResult]           = useState(null);    // { outputs: [{userProject, xml, stats}], auditIds }
  const [loading, setLoading]         = useState("");
  const [uiLoading, setUiLoading]     = useState("");      // global UI feedback spinner
  const [genProgress, setGenProgress] = useState(null);    // { pct, phase, msg } while generating XML; null = idle
  const [error, setErrorRaw]          = useState("");
  const [errorConflictRows, setErrorConflictRows] = useState(null); // tabular detail for duplicate-station errors
  const [toast, setToast]             = useState("");      // transient success message
  // StepUnitTypes has its own toast for unit-type actions; this one covers the
  // expansion flow, which is driven from App rather than from that step.
  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  };
  // setError(str) clears conflictRows (existing call sites, unchanged behavior).
  // setError(Error) — e.g. setError(e) from a catch block — also captures e.conflictRows
  // (attached by api.js on "Duplicate stations" 400s) for tabular display in the banner.
  const setError = (errOrMsg) => {
    if (errOrMsg instanceof Error) {
      setErrorRaw(errOrMsg.message);
      setErrorConflictRows(errOrMsg.conflictRows || null);
    } else {
      setErrorRaw(errOrMsg);
      setErrorConflictRows(null);
    }
  };
  const [unitInstanceConflictData, setUnitInstanceConflictData] = useState(null);
  const [isResolvingUnitConflicts, setIsResolvingUnitConflicts] = useState(false);
  const [importPreview, setImportPreview] = useState(null); // { token, diffResult }
  const [importDiff, setImportDiff]   = useState(null);     // diff result from compute-diff

  // ── Unit Type state ─────────────────────────────────────────────────────
  const [unitTypes, setUnitTypes]           = useState([]);   // global library list
  const [unitInstances, setUnitInstances]   = useState([]);   // per-project
  const [savedProjectId, setSavedProjectId] = useState(null); // DB id of current project
  // { groups, skipped, ambiguous, totalRows, ioImportId, hardwareMappings } handed off
  // from the unified IO screen; `groups` is one entry per controller the rows split across.
  const [pendingHwMapping, setPendingHwMapping] = useState(null);
  const [compositeCmTypes, setCompositeCmTypes] = useState([]); // global composite library
  const [projectConfig, setProjectConfig]   = useState(null);  // PCS7 hardware IDs
  const [valveCommands, setValveCommands]   = useState([]);    // user-editable mode command lookup
  const [userProjectConfigModal, setUserProjectConfigModal] = useState(null); // { userProjectName, projectId }
  const [userProjectConfigRefresh, setUserProjectConfigRefresh] = useState({}); // userProjectName -> bump counter
  const [hwControllers, setHwControllers] = useState([]); // hw_controllers rows for the active project

  // ── Unit Connections state ─────────────────────────────────────────────────
  const [unitConnections, setUnitConnections]           = useState({});     // unitTypeId -> connections[]
  const [cmTypeVarCache, setCmTypeVarCache]             = useState({});     // member alias -> {vars, subMembers, ...}

  // Sync URL with step changes
  useEffect(() => {
    const route = STEP_TO_ROUTE[step];
    if (route && location.pathname !== route) {
      navigate(route, { replace: true });
    }
  }, [step, navigate, location.pathname]);

  // Handle URL changes (browser back/forward buttons)
  useEffect(() => {
    const newStep = ROUTE_TO_STEP[location.pathname] ?? 0;
    if (newStep !== step) {
      setStep(newStep);
    }
  }, [location.pathname]);

  // Load hw controllers for the Instances grid's controller picker. Refreshed on
  // entering Instances (6) or HW Config (7) so edits made in HW Config show up.
  useEffect(() => {
    if (!savedProjectId || (step !== 6 && step !== 7)) return;
    listHwControllers(savedProjectId).then(setHwControllers).catch(() => setHwControllers([]));
  }, [savedProjectId, step]);

  // Check library status + load unit types + composite types whenever the
  // active project changes. These are all project-scoped now, so nothing to
  // load until a project is selected/saved (savedProjectId becomes non-null).
  useEffect(() => {
    if (!savedProjectId) return;
    getLibraryStatus(savedProjectId)
      .then(s => {
        setLibStatus(s);
        // Any library type feeds the Instances grid's profile lookup, so gate on
        // the whole library rather than the ControlModule count alone.
        if (s.cm_count > 0 || s.em_count > 0 || s.eph_count > 0) loadCmTypes(savedProjectId);
        else { setCmTypes([]); setProfiles([]); }
      })
      .catch(e => console.error('Failed to load library status:', e));
    loadUnitTypes();
    loadCompositeCmTypesList();
    loadValveCommands();
  }, [savedProjectId]);

  // Two-phase render for the Instances tab (step 6): the grid renders 2000 rows
  // synchronously, which blocks the main thread for several seconds and prevents
  // the browser from painting the spinner. So we hold the grid back for one paint:
  // goTo() sets uiLoading + step, this effect waits until the spinner has actually
  // been painted (double rAF), then clears uiLoading so the grid mounts next frame.
  useEffect(() => {
    if (step === 6 && uiLoading) {
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setUiLoading(""));
      });
      return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
    }
  }, [step, uiLoading]);

  async function loadValveCommands() {
    try {
      const rows = await getValveCommands();
      setValveCommands(rows.map(r => ({ label: `${r.name} (${r.value})`, value: r.value, name: r.name })));
    } catch (_) {}
  }

  async function loadUnitTypes() {
    if (!savedProjectId) { setUnitTypes([]); return; }
    try { setUnitTypes(await getUnitTypes(savedProjectId)); } catch (_) {}
  }

  async function loadCompositeCmTypesList() {
    if (!savedProjectId) { setCompositeCmTypes([]); return; }
    try { setCompositeCmTypes(await listCompositeCmTypes(savedProjectId)); } catch (_) {}
  }

  async function loadUnitInstances(projectId) {
    try {
      setUnitInstances(await getUnitInstances(projectId));
    } catch (_) {}
  }

  async function loadProjectConfig(projectId) {
    try { setProjectConfig(await getProjectConfig(projectId)); } catch (_) {}
  }

  // Load connections and variables when unit type is selected
  async function loadUnitTypeConnections(unitTypeId) {
    try {
      const [conns, vars] = await Promise.all([
        getUnitTypeConnections(savedProjectId, unitTypeId),
        getCmTypeVariablesForUnit(savedProjectId, unitTypeId)
      ]);
      setUnitConnections(prev => ({ ...prev, [unitTypeId]: conns }));
      setCmTypeVarCache(vars);
    } catch (err) {
      setError(`Failed to load connections: ${err.message}`);
    }
  }

  async function saveUnitConnectionsEditor(unitTypeId, connections) {
    setError("");
    try {
      await saveUnitTypeConnections(savedProjectId, unitTypeId, connections, true);
      setUnitConnections(prev => ({ ...prev, [unitTypeId]: connections }));
    } catch (err) {
      const msg = `Failed to save connections: ${err.message}`;
      setError(msg);
      throw new Error(msg); // re-throw so caller knows save failed
    }
  }

  // `projectId` is passed explicitly during project hydration, where
  // `savedProjectId` may not have propagated through state yet.
  async function loadCmTypes(projectId = savedProjectId) {
    const types = await getCmTypes(projectId);
    setCmTypes(types);
    setProfiles(types.map(cm => ({
      id:            cm.name,
      cmType:        cm.name,
      libType:       cm.cm_type,   // "ControlModule" | "EquipmentModule" | "EquipmentPhase"
      comment:       cm.comment,
      samplingTime:  cm.sampling_time,
      totalBlocks:   cm.total_blocks,
      optionalBlocks: cm.optional_blocks,
      // We don't know which are default-on until we load blocks for this CM type
      // enabledBlocks is populated lazily when user selects the CM in CMT Config
      enabledBlocks: null,
      roles:         null,   // loaded lazily via ensureBlocksLoaded
    })));
  }

  // Lazy-load block details for a CM type when needed
  async function ensureBlocksLoaded(cmTypeName) {
    const existing = cmtProfiles.find(p => p.id === cmTypeName);
    if (existing?.subBlocks && existing?.roles !== null) return existing; // already fully loaded
    const detail = await getCmTypeBlocks(savedProjectId, cmTypeName);

    // Load saved user preferences for enabled blocks
    let enabledBlocks = existing?.enabledBlocks;
    if (!enabledBlocks) {
      try {
        const prefs = await getCmTypeBlockPrefs(savedProjectId, cmTypeName);
        if (prefs?.enabledBlocks?.length > 0) {
          enabledBlocks = prefs.enabledBlocks;
        }
      } catch (_) {}
    }

    // Fall back to defaults if no saved preferences and not from a project
    if (!enabledBlocks) {
      enabledBlocks = detail.subBlocks
        .filter(b => !b.optional || DEFAULT_ON_OPTIONAL.includes(b.name))
        .map(b => b.name);
    }

    const roles = detail.roles || [];
    const roleKindMap = detail.roleKindMap || {};
    setProfiles(prev => prev.map(p =>
      p.id === cmTypeName ? { ...p, subBlocks: detail.subBlocks, enabledBlocks, roles, roleKindMap } : p
    ));
    return { ...existing, subBlocks: detail.subBlocks, enabledBlocks, roles, roleKindMap };
  }

  // ── Step 1: upload library ───────────────────────────────────────────────
  async function handleUpload(file) {
    setLoading("Uploading and parsing library…");
    setError("");
    setImportDiff(null);
    try {
      const r = await previewLibraryUpload(savedProjectId, file, pct => setLoading(`Uploading… ${pct}%`));
      setLoading("Computing diff…");
      // Compute diff to show what will change
      const diff = await computeLibraryDiff(savedProjectId, r.token);
      setLoading("");
      setImportPreview({ token: r.token });
      setImportDiff(diff);
    } catch (e) {
      setError(e.message);
      setLoading("");
    }
  }

  async function handleImportConfirm(selectedNames) {
    setLoading("Importing selected types…");
    setError("");
    try {
      const r = await importLibrary(savedProjectId, importPreview.token, [...selectedNames]);
      setImportPreview(null);
      setImportDiff(null);
      setLoading(`Imported ${r.new} new, ${r.updated} updated, ${r.blocks} blocks, ${r.vars} vars`);
      await loadCmTypes();
      const status = await getLibraryStatus(savedProjectId);
      setLibStatus(status);
      setTimeout(() => { setLoading(""); }, 1200);
    } catch (e) {
      setError(e.message);
      setLoading("");
    }
  }

  async function handleDeleteCmType(name) {
    if (!window.confirm(`Remove "${name}" from the library?`)) return;
    try {
      await deleteCmType(savedProjectId, name);
      const types = await getCmTypes(savedProjectId);
      setCmTypes(types);
      setProfiles(prev => prev.filter(p => p.id !== name));
      const status = await getLibraryStatus(savedProjectId);
      setLibStatus(status);
    } catch (e) {
      setError(e.message);
    }
  }

  // ── Project load ─────────────────────────────────────────────────────────
  // The `loading` flag also suppresses auto-save while we're hydrating state
  // from the server — otherwise the partial loads would each trigger a save.
  const hydratingRef = useRef(false);
  // Save As coordination with auto-save (see handleSaveAs / suspendAutoSave).
  const pendingSaveRef       = useRef(null);  // last saveProject() promise
  const autoSaveSuspendedRef = useRef(false);
  const autoSaveSkippedRef   = useRef(false);

  // Deep link used by the admin area ("Open" on any project): /projects?open=<id>
  useEffect(() => {
    const openId = Number(new URLSearchParams(location.search).get('open'));
    if (!openId) return;
    navigate({ pathname: location.pathname, search: '' }, { replace: true });
    loadProjectIntoState(openId).catch(() => {});
  }, [location.search]); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadProjectIntoState(id) {
    hydratingRef.current = true;
    try {
      const proj = await getProject(id);
      setSavedProjectId(proj.id);
      setSavedProjectName(proj.name);
      loadUnitInstances(proj.id);
      loadProjectConfig(proj.id);
      setUserProjects(proj.userProjects || []);
      // Load this project's cmTypes/cmtProfiles directly rather than clearing
      // them and waiting for the savedProjectId effect. The Instances grid
      // resolves each instance's profile by id, so an empty profile list makes
      // every row filter out — leaving a populated project looking empty.
      await loadCmTypes(proj.id).catch(() => { setCmTypes([]); setProfiles([]); });

      // Hierarchy: each row has a DB id; we adopt those directly as client ids
      // (stringified) so existing relationships survive without remapping.
      const dbToClient = {};
      const hyd = (proj.hierarchy || []).map(f => {
        const cid = `db${f.id}`;
        dbToClient[f.id] = cid;
        return {
          id:        cid,
          parentId:  f.parent_id != null ? `db${f.parent_id}` : null,
          name:      f.name,
          s88Type:   f.s88_type || "",
          sortOrder: f.sort_order ?? 0,
        };
      });
      setHierarchy(hyd);

      setInstances(proj.instances.map((i, idx) => {
        const inst = {
          id:               Date.now() + idx,
          profileId:        i.cm_type,
          instanceName:     i.instance_name,
          samplingTime:     i.sampling_time || "1000",
          userProject:      i.user_project || "",
          hwControllerId:   i.hw_controller_id != null ? String(i.hw_controller_id) : "",
          folderId:         i.folder_id != null ? dbToClient[i.folder_id] || "" : "",
          roleAssignments:  i.role_assignments || {},
          compositeGroupId: i.composite_group_id ?? undefined,
          compositeId:      i.composite_id      ?? undefined,
          memberIdx:        i.member_idx        ?? undefined,
          source:           i.source || "manual",
          connections:      i.connections || [],
        };
        // Auto-hydrate: if this is a composite member but connections are empty,
        // it likely was created manually or is from an old save. Mark for lazy
        // hydration so connections are populated when the composite detail loads.
        if (inst.compositeId != null && inst.memberIdx != null && !inst.connections.length) {
          inst._needsConnections = true;
        }
        return inst;
      }));
      // Stay on the Projects step — the user reviews user projects and
      // clicks Continue when ready.
    } finally {
      // Release on the next tick so the state updates above don't trigger a save.
      setTimeout(() => { hydratingRef.current = false; }, 0);
    }
  }

  // ── Save ──────────────────────────────────────────────────────────────────
  // Serialize the entire working set (user projects, hierarchy, instances incl.
  // their IO `connections`, block prefs) into the POST /api/projects shape.
  // Shared by saveProjectNow() and Save As (which sends it as `workingSet`).
  function buildSavePayload(name) {
    // Hierarchy: send in topological order (parents before children) so the
    // backend can resolve parentClientId → dbId in a single pass.
    const orderedHierarchy = topoSortHierarchy(hierarchy);

    return {
      name,
      comment:      "",
      userProjects,
      hierarchy:    orderedHierarchy.map((f, idx) => ({
        clientId:       f.id,
        parentClientId: f.parentId,
        name:           f.name,
        s88_type:       f.s88Type || null,
        sort_order:     idx,
      })),
      instances:    instances.map(i => ({
        cm_type:            i.profileId,
        instance_name:      i.instanceName,
        sampling_time:      i.samplingTime,
        user_project:       i.userProject || null,
        hw_controller_id:   i.hwControllerId ? Number(i.hwControllerId) : null,
        folder_client_id:   i.folderId || null,
        role_assignments:   i.roleAssignments || {},
        composite_group_id: i.compositeGroupId ?? null,
        composite_id:       i.compositeId      ?? null,
        member_idx:         i.memberIdx        ?? null,
        source:             i.source || "manual",
        connections:        i.connections || [],
      })),
      cmtProfiles:  cmtProfiles
        .filter(p => p.enabledBlocks)
        .map(p => ({ cmType: p.id, enabledBlocks: p.enabledBlocks })),
    };
  }

  // Persist the working set. Returns a promise so callers that need the DB to be
  // current — e.g. "Generate Connections" — can await it first.
  async function saveProjectNow() {
    if (!savedProjectName.trim()) return;
    const pending = saveProject(buildSavePayload(savedProjectName));
    // Save As waits on this so it never races an in-flight auto-save.
    pendingSaveRef.current = pending;
    const resp = await pending;

    // A brand-new project has no DB id until this first save round-trips —
    // adopt it now, otherwise savedProjectId stays null (and any action that
    // needs it, like uploading a PCS7 config, sends "null" as the project id)
    // until the user navigates away and reloads the project explicitly.
    if (resp?.id != null && savedProjectId == null) {
      setSavedProjectId(resp.id);
    }

    // Rewrite freshly-created (`cf…`) client folder ids to their assigned DB ids.
    // Existing `db…` ids are preserved by the backend (same row reused).
    const map = resp?.folderIdMap || {};
    const needsRemap = Object.keys(map).some(k => !k.startsWith("db"));
    if (needsRemap) {
      const remap = cid => {
        if (!cid) return cid;
        if (cid.startsWith("db")) return cid;
        return map[cid] != null ? `db${map[cid]}` : cid;
      };
      hydratingRef.current = true;
      setHierarchy(prev => prev.map(f => ({
        ...f,
        id:       remap(f.id),
        parentId: f.parentId ? remap(f.parentId) : null,
      })));
      setInstances(prev => prev.map(i => ({
        ...i,
        folderId: i.folderId ? remap(i.folderId) : "",
      })));
      setTimeout(() => { hydratingRef.current = false; }, 0);
    }
    setProjectListVersion(v => v + 1);
    return resp;
  }

  // ── Auto-save ───────────────────────────────────────────────────────────
  // Debounce every change to the working set; persists transparently.
  // While the Save As dialog is open, auto-save is held back so pending edits go
  // into the copy rather than the original; a held-back save runs if the dialog
  // is cancelled (see resumeAutoSave).
  useEffect(() => {
    if (!savedProjectName.trim()) return;
    if (hydratingRef.current) return;
    const handle = setTimeout(() => {
      if (autoSaveSuspendedRef.current) { autoSaveSkippedRef.current = true; return; }
      saveProjectNow().catch(e => setError(`Auto-save failed: ${e.message}`));
    }, 600);
    return () => clearTimeout(handle);
  }, [savedProjectName, userProjects, instances, cmtProfiles, hierarchy]);

  // ── Save As ─────────────────────────────────────────────────────────────
  function suspendAutoSave() {
    autoSaveSuspendedRef.current = true;
    autoSaveSkippedRef.current = false;
  }
  // Dialog closed without saving a copy: the original keeps auto-saving as usual,
  // starting with any save that was held back while the dialog was open.
  function resumeAutoSave() {
    autoSaveSuspendedRef.current = false;
    if (autoSaveSkippedRef.current) {
      autoSaveSkippedRef.current = false;
      saveProjectNow().catch(e => setError(`Auto-save failed: ${e.message}`));
    }
  }

  // Write a full copy of the current project — server-side data plus the current
  // (possibly unsaved) working set — under `name`, then switch to it. The original
  // is not modified. Throws the API error (e.code) for the dialog to handle.
  async function handleSaveAs(name, { overwrite = false } = {}) {
    // An auto-save already in flight may be the one that gives a brand-new
    // project its id; wait for it so we copy rather than duplicate.
    let sourceProjectId = savedProjectId;
    if (pendingSaveRef.current) {
      const r = await pendingSaveRef.current.catch(() => null);
      if (sourceProjectId == null && r?.id != null && r.name === savedProjectName) sourceProjectId = r.id;
    }
    const resp = await saveProjectAs({
      sourceProjectId,              // null → project was never saved: write working set only
      name,
      overwrite,
      workingSet: buildSavePayload(name),
    });
    // Switch to the copy. Hydration suppresses auto-save, and the name change
    // cancels any held-back save of the original.
    autoSaveSkippedRef.current = false;
    try {
      await loadProjectIntoState(resp.id);
    } catch (e) {
      const err = new Error(`Saved as '${resp.name}', but opening it failed: ${e.message}. Open it from Saved projects.`);
      err.code = "OPEN_FAILED";
      setProjectListVersion(v => v + 1);
      throw err;
    }
    autoSaveSuspendedRef.current = false;
    setProjectListVersion(v => v + 1);
    return resp;
  }

  function toggleBlock(profileId, blockName) {
    setProfiles(prev => prev.map(p => {
      if (p.id !== profileId) return p;
      const has = p.enabledBlocks?.includes(blockName);
      const nextEnabled = has
        ? p.enabledBlocks.filter(b => b !== blockName)
        : [...(p.enabledBlocks || []), blockName];
      // Save to database
      saveCmTypeBlockPrefs(savedProjectId, profileId, nextEnabled).catch(err => {
        console.error('Failed to save block preferences:', err);
      });
      return { ...p, enabledBlocks: nextEnabled };
    }));
  }

  // ── Helper: Extract IO and Value connections for a composite member ──────
  function extractMemberConnections(detail, memberIdx) {
    if (!detail?.connections || memberIdx == null) return [];
    return (detail.connections || [])
      .filter(c => Number(c.to_member_idx) === memberIdx)
      .map(c => {
        if (c.conn_type === "io_connection") {
          return {
            conn_type: "io_connection",
            target_block: c.block_name || "",
            target_pin:   c.to_var_name || "",
            prefix:       c.prefix || "",
            suffix:       c.suffix || "",
            signal_type:  c.dtype || c.signal_type || "DI",
            required:     c.required ? 1 : 0,
          };
        } else if (c.conn_type === "value") {
          return {
            conn_type: "value",
            target_pin: c.to_var_name || "",
            value_mode: c.value_mode || "static",
            static_value: c.static_value || "",
            column: c.column || "",
            prefix: c.prefix || "",
            suffix: c.suffix || "",
          };
        }
        return null;
      })
      .filter(Boolean);
  }

  // ── Add instances from a composite CM type ──────────────────────────────
  // baseName: the tag / instrument name (used as-is for the primary member)
  // memberFolders: { memberIdx -> folderId } – each member's assigned folder (manual placement, no hierarchy rules)
  // When manually adding (not from import/generation), ignore composite type's hierarchy_folder rules
  async function addCompositeInstances({ compositeId, baseName, memberFolders = {}, userProject }) {
    const detail = await getCompositeCmType(savedProjectId, compositeId);

    const members = detail.members || [];
    if (!members.length) return;

    let newHierarchy = [...hierarchy];

    // For manual addition: use the exact folder assignments provided (memberFolders[idx]),
    // ignoring the composite type's hierarchy_folder rules.
    const memberFolderIds = members.map((m, idx) => memberFolders[idx] || null);

    // Derive instance name for each member
    const groupId = Date.now(); // unique id for this composite group
    const existingNames = new Set(instances.map(i => i.instanceName));
    const newInstances = [];
    members.forEach((m, i) => {
      const name = m.is_primary
        ? baseName
        : `${m.name_prefix || ""}${baseName}${m.name_suffix || ""}`;
      if (existingNames.has(name)) return; // skip duplicate (e.g. shared project-scope instance)
      existingNames.add(name);
      const memberConnections = extractMemberConnections(detail, i);
      const resolvedUserProject = userProject || userProjects[0] || "";
      const matchingController = hwControllers.find(c => c.user_project === resolvedUserProject);
      newInstances.push({
        id:              groupId + i,
        profileId:       m.cm_type_name || cmtProfiles[0]?.id || "",
        instanceName:    name,
        samplingTime:    "1000",
        userProject:     resolvedUserProject,
        hwControllerId:  matchingController ? String(matchingController.id) : "",
        folderId:        memberFolderIds[i] || "",
        roleAssignments: {},
        source:          "manual",
        connections:     memberConnections,
        // Composite wiring metadata — used during XML generation
        compositeGroupId: groupId,
        compositeId:      compositeId,
        memberIdx:        i,
      });
    });
    setInstances(prev => [...prev, ...newInstances]);
  }

  function addInstance(preferredLibType) {
    const leaves = leafFolders(hierarchy);
    // Pick the first profile matching the preferred type, fallback to first overall
    const defaultProfile = preferredLibType
      ? (cmtProfiles.find(p => p.libType === preferredLibType) || cmtProfiles[0])
      : cmtProfiles[0];
    const prefix = preferredLibType === "EquipmentModule" ? "EM_"
                 : preferredLibType === "EquipmentPhase"  ? "EPH_"
                 : "CM_";
    setInstances(prev => {
      // Count existing instances of the same type for a clean index
      const sameType = prev.filter(i => {
        const p = cmtProfiles.find(x => x.id === i.profileId);
        return !preferredLibType || p?.libType === preferredLibType;
      });
      // Default to the first controller (if any); userProject is derived from it.
      const defaultController = hwControllers[0];
      return [...prev, {
        id:              Date.now(),
        profileId:       defaultProfile?.id || "",
        instanceName:    `${prefix}${String(sameType.length + 1).padStart(3, "0")}`,
        samplingTime:    "1000",
        userProject:     defaultController?.user_project || "",
        hwControllerId:  defaultController ? String(defaultController.id) : "",
        folderId:        leaves[0]?.id || "",
        roleAssignments: {},
        source:          "manual",
      }];
    });
  }
  async function removeInstance(id) {
    const inst = instances.find(i => i.id === id);
    if (!inst) return;

    // Delete from database first if instance has been saved
    if (savedProjectId && inst.instanceName) {
      try {
        await deleteProjectInstance(savedProjectId, inst.instanceName);
      } catch (err) {
        setError(`Failed to delete instance: ${err.message}`);
        return; // Don't remove from UI if delete failed
      }
    }

    // Only remove from UI after successful database deletion
    setInstances(p => p.filter(i => i.id !== id));
  }
  // Multi-select delete — one bulk request instead of one DELETE per instance.
  // Firing N individual requests (the old removeInstance loop) was the whole
  // reason deleting a couple thousand instances took 15+ seconds.
  async function removeInstances(ids) {
    const idSet = new Set(ids);
    const targets = instances.filter(i => idSet.has(i.id));
    if (!targets.length) return;

    if (savedProjectId) {
      const names = targets.filter(i => i.instanceName).map(i => i.instanceName);
      if (names.length) {
        try {
          await deleteProjectInstances(savedProjectId, names);
        } catch (err) {
          setError(`Failed to delete instances: ${err.message}`);
          return; // Don't remove from UI if delete failed
        }
      }
    }

    setInstances(p => p.filter(i => !idSet.has(i.id)));
  }
  function updateInstance(id,k,v) {
    setInstances(p => p.map(i => {
      if (i.id !== id) return i;
      // Picking a controller also derives userProject from it — generation still
      // groups instances by that string, so the two must stay in sync client-side.
      if (k === "hwControllerId") {
        const ctrl = hwControllers.find(c => String(c.id) === String(v));
        return { ...i, hwControllerId: v, userProject: ctrl?.user_project || "" };
      }
      return { ...i, [k]: v };
    }));
  }
  function updateInstanceRole(id, role, assignedInstanceName) {
    setInstances(p => p.map(i => {
      if (i.id !== id) return i;
      const ra = { ...(i.roleAssignments || {}) };
      if (assignedInstanceName) ra[role] = assignedInstanceName;
      else delete ra[role];
      return { ...i, roleAssignments: ra };
    }));
  }

  async function handleGenerate() {
    if (genProgress) return;   // already generating — prevent double-submit
    setError("");
    try {
      if (!userProjects.length) throw new Error("Define at least one user project");
      if (instances.some(i => !i.userProject)) throw new Error("Every instance must be assigned to a controller that belongs to a user project — assign one in the Instances grid, or set the controller's user project in HW Config");

      // Build the payload — enabledBlocks must be loaded for each used CM type.
      // Keep each ensureBlocksLoaded() result: it calls setProfiles(), but that
      // update is not visible to the `cmtProfiles` captured by this closure, so
      // reading state below would yield the pre-load value and send an empty
      // enabledBlocks — which drops every optional block from the export.
      const usedTypes = [...new Set(instances.map(i => i.profileId))];
      const loadedProfiles = {};
      for (const t of usedTypes) loadedProfiles[t] = await ensureBlocksLoaded(t);

      // Folder ids must be DB-resolved (`db…` prefix) before generate — the backend
      // looks them up in the persisted hierarchy. If any `cf…` is still pending,
      // the auto-save hasn't flushed yet; ask the user to wait a moment.
      const pendingFolder = hierarchy.some(f => !f.id?.startsWith("db"));
      if (pendingFolder) throw new Error("Saving hierarchy… try again in a moment.");
      const folderClientToDb = Object.fromEntries(
        hierarchy.map(f => [f.id, Number(f.id.slice(2))])
      );

      const payload = instances.map(inst => {
        const profile = loadedProfiles[inst.profileId]
          ?? cmtProfiles.find(p => p.id === inst.profileId);
        return {
          cmType:           inst.profileId,
          instanceName:     inst.instanceName,
          samplingTime:     inst.samplingTime,
          userProject:      inst.userProject,
          // Routes this instance to its controller's <Device> during generation.
          hwControllerId:   inst.hwControllerId ? Number(inst.hwControllerId) : null,
          folderId:         folderClientToDb[inst.folderId] ?? null,
          enabledBlocks:    profile?.enabledBlocks || [],
          roleAssignments:  inst.roleAssignments || {},
          // Composite wiring metadata (undefined for plain instances)
          compositeGroupId: inst.compositeGroupId ?? null,
          compositeId:      inst.compositeId      ?? null,
          memberIdx:        inst.memberIdx         ?? null,
        };
      });

      // Stream generation with a live top progress bar. Non-blocking: the user can
      // switch tabs while this runs; the bar lives in top-level App state.
      setGenProgress({ pct: 0, phase: "starting", msg: "Starting generation…" });
      const r = await generateXMLStream({
        projectName: savedProjectName,
        userProjects,
        instances:   payload,
        generatedBy: "", // backend will use process.env.USERNAME
      }, p => setGenProgress(p));
      setResult(r);
      setGenProgress(null);
      setStep(8);   // jump to the Generate tab, which renders the output
    } catch (e) {
      setError(e.message);
      setGenProgress(null);
    }
  }

  const onApplyUnitConflictResolutions = async (resolutions) => {
    if (!savedProjectId || !unitInstanceConflictData) return;
    setIsResolvingUnitConflicts(true);
    try {
      // Apply resolutions and expand
      const result = await expandUnitInstancesWithResolution(
        savedProjectId,
        unitInstanceConflictData.plannedInstances,
        resolutions
      );

      // Close modal
      setUnitInstanceConflictData(null);

      // Show toast with action counts
      const { created, updated, skipped } = result.resolutions || {};
      const parts = [];
      if (created > 0) parts.push(`${created} created`);
      if (updated > 0) parts.push(`${updated} updated`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      const summary = parts.length > 0 ? parts.join(', ') : 'Instances expanded successfully.';
      showToast(summary);

      // Reload project and instances
      await loadProjectIntoState(savedProjectId);
      loadUnitInstances(savedProjectId);
    } catch (e) {
      setError(e.message);
    } finally {
      setIsResolvingUnitConflicts(false);
    }
  };

  function goTo(i) {
    if (i > 0 && !savedProjectName.trim()) {
      setError("Select or create a project first.");
      setStep(0);
      return;
    }
    setError("");
    // Show spinner immediately when navigating to Instances tab (step 6). The
    // grid render is what's slow (2000 rows block the main thread), so we always
    // show it — the effect above clears it after the spinner paints, letting the
    // grid mount on the following frame.
    if (i === 6) {
      setUiLoading("Loading instances...");
    }
    setStep(i);
  }

  return (
    <GlobalLoadingProvider uiLoading={uiLoading} setUiLoading={setUiLoading}>
      <div className="app-shell" style={{ fontFamily: "var(--font-sans)", fontSize: 14, color: "var(--color-text-primary)" }}>
      <TitleBar
        sidebarExpanded={sidebarExpanded}
        onToggleSidebar={() => setSidebarExpanded(v => !v)}
        projectName={savedProjectName}
      />
      <div className="app-main">
        {/* Sidebar Navigation */}
        <Sidebar
          expanded={sidebarExpanded}
          onExpandedChange={setSidebarExpanded}
          activeStep={step}
          onStepChange={goTo}
          libStatus={libStatus}
          projectName={savedProjectName}
          instanceCount={instances.length}
        />

        {/* Main Content Area */}
        <div className="app-content">
          {/* Non-blocking XML-generation progress bar, pinned to the top */}
          <ProgressBar progress={genProgress} />
          {/* Admin-only: warns when the open project belongs to someone else */}
          <OwnerBanner projectId={savedProjectId} />

          {error && (
            <div style={{ background: "var(--sx-red-bg)", border: "1px solid var(--sx-red-border)", borderRadius: "var(--border-radius-md)",
                padding: "8px 12px", marginBottom: "1rem", fontSize: 13, color: "var(--sx-red-strong)" }}>
              <div>{error}</div>
              {errorConflictRows && errorConflictRows.length > 0 && (
                <table style={{ marginTop: 8, borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--sx-red-border)" }}>
                      <th style={{ textAlign: "left", padding: "4px 8px" }}>Address</th>
                      <th style={{ textAlign: "left", padding: "4px 8px" }}>Name</th>
                      <th style={{ textAlign: "left", padding: "4px 8px" }}>IP</th>
                      <th style={{ textAlign: "left", padding: "4px 8px" }}>Conflict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {errorConflictRows.map((r, i) => (
                      <tr key={i} style={{ borderBottom: "1px solid var(--sx-red-bg)" }}>
                        <td style={{ padding: "4px 8px", fontFamily: "var(--font-mono)" }}>{r.address}</td>
                        <td style={{ padding: "4px 8px", fontFamily: "var(--font-mono)" }}>{r.name || "—"}</td>
                        <td style={{ padding: "4px 8px", fontFamily: "var(--font-mono)" }}>{r.ip || "—"}</td>
                        <td style={{ padding: "4px 8px" }}>{r.reasons.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {uiLoading && <Spinner message={uiLoading} />}

          {step === 0 && (
            <StepProjects libStatus={libStatus} loading={loading}
          savedProjectName={savedProjectName}
          savedProjectId={savedProjectId}
          projectListVersion={projectListVersion}
          userProjects={userProjects} setUserProjects={setUserProjects}
          instances={instances} setInstances={setInstances}
          projectConfig={projectConfig} onProjectConfigChange={setProjectConfig}
          userProjectConfigModal={userProjectConfigModal} setUserProjectConfigModal={setUserProjectConfigModal}
          userProjectConfigRefresh={userProjectConfigRefresh} setUserProjectConfigRefresh={setUserProjectConfigRefresh}
          onCreateProject={name => {
            setSavedProjectName(name);
            setSavedProjectId(null);
            setInstances([]);
            setUnitInstances([]);
            setUserProjects([]);
            setHierarchy([]);
            setProjectConfig(null);
            setCmTypes([]);
            setProfiles([]);
          }}
          onLoadProject={loadProjectIntoState}
          onSaveAs={handleSaveAs}
          onSaveAsOpen={suspendAutoSave}
          onSaveAsCancel={resumeAutoSave}
          setError={setError} />
      )}
          {step === 1 && (
            <StepIOImport
              savedProjectId={savedProjectId}
              cmtProfiles={cmtProfiles}
              compositeCmTypes={compositeCmTypes}
              onPromoted={() => savedProjectId && loadProjectIntoState(savedProjectId)}
              onImportHardware={async (ioImportId, hardwareMappings) => {
                try {
                  // hardwareMappings is { excelColumn: hwField } — find the column bound to AS.
                  const asColumn = Object.keys(hardwareMappings)
                    .find(col => hardwareMappings[col] === 'as_assignment');
                  if (!asColumn) {
                    setError('AS Assignment column is not mapped. Map it on the column-mapping screen and retry.');
                    return;
                  }
                  const orderNoColumn = Object.keys(hardwareMappings)
                    .find(col => hardwareMappings[col] === 'module_order_no') || null;

                  // The server groups the rows by AS value and stages each group into
                  // its own controller's hw_excel_raw.
                  const result = await ingestIoRowsSplitByAs(savedProjectId, ioImportId, asColumn, orderNoColumn);

                  if (!result.groups || result.groups.length === 0) {
                    const seen = (result.skipped || []).map(s => `"${s.asValue || '(blank)'}"`).join(', ');
                    setError(`No rows matched any controller. AS values found in the sheet: ${seen || 'none'}. ` +
                             `Check the AS column mapping, or upload a baseline CFG for those controllers.`);
                    return;
                  }

                  setPendingHwMapping({
                    groups:    result.groups,      // [{ hwImportId, controllerName, rowCount }]
                    skipped:   result.skipped,
                    ambiguous: result.ambiguous,
                    totalRows: result.totalRows,
                    ioImportId, hardwareMappings,
                  });
                  setStep(7);
                } catch (e) {
                  setError(e.message);
                }
              }}
              setError={setError} />
          )}
          {step === 2 && (
            <StepEphEmImport
              key={savedProjectId}
              projectId={savedProjectId}
              onComplete={() => savedProjectId && loadProjectIntoState(savedProjectId)}
            />
          )}
          {step === 3 && (
            <StepLibrary libStatus={libStatus} loading={loading}
              projectId={savedProjectId}
              onUpload={handleUpload}
              cmtProfiles={cmtProfiles} ensureLoaded={ensureBlocksLoaded} toggleBlock={toggleBlock}
              onDelete={handleDeleteCmType}
              onCompositesChange={loadCompositeCmTypesList}
              onToggleConditional={async (blockId, isConditional) => {
                await toggleBlockConditional(savedProjectId, blockId, isConditional);
                setProfiles(prev => prev.map(p => {
                  if (!p.subBlocks) return p;
                  return { ...p, subBlocks: p.subBlocks.map(b =>
                    b.id === blockId ? { ...b, isConditional } : b
                  )};
                }));
              }}
              onVarDefaultChange={(cmTypeName, varId, newVal) => {
                setProfiles(prev => prev.map(p => {
                  if (p.id !== cmTypeName || !p.subBlocks) return p;
                  return { ...p, subBlocks: p.subBlocks.map(b => ({
                    ...b,
                    vars: b.vars.map(v => v.id === varId ? { ...v, val: newVal } : v),
                  }))};
                }));
              }}
              onVarValidChange={(cmTypeName, varId, isValid) => {
                setProfiles(prev => prev.map(p => {
                  if (p.id !== cmTypeName || !p.subBlocks) return p;
                  return { ...p, subBlocks: p.subBlocks.map(b => ({
                    ...b,
                    vars: b.vars.map(v => v.id === varId ? { ...v, isValid } : v),
                  }))};
                }));
              }}
              valveCommands={valveCommands}
              onValveCommandsChange={loadValveCommands}
              onLibraryImported={async () => {
                // loadCmTypes() resets each profile's enabledBlocks/subBlocks to null,
                // which is what forces ensureBlocksLoaded to refetch from the server.
                await loadCmTypes();
                await loadCompositeCmTypesList();
                try { setLibStatus(await getLibraryStatus(savedProjectId)); } catch (_) {}
              }} />
          )}
          {importDiff && (
            <LibraryImportReview
              diffResult={importDiff}
              onImport={handleImportConfirm}
              onCancel={() => { setImportPreview(null); setImportDiff(null); }} />
          )}
          {step === 4 && (
            <StepUnitTypes
              unitTypes={unitTypes}
              unitInstances={unitInstances}
              cmtProfiles={cmtProfiles}
              compositeCmTypes={compositeCmTypes}
              userProjects={userProjects}
              savedProjectId={savedProjectId}
              ensureLoaded={ensureBlocksLoaded}
              loading={loading}
              setError={setError}
              onUnitTypesChange={loadUnitTypes}
              onExpand={async () => {
                if (!savedProjectId) return;
                setLoading("Detecting instance conflicts…");
                try {
                  // Detect conflicts from unit instance expansion. This is a
                  // read-only probe — nothing is written until we expand below.
                  const conflictResult = await detectUnitInstanceConflicts(savedProjectId);

                  if (conflictResult.conflicts.length > 0) {
                    // Show modal; wait for user resolution
                    setUnitInstanceConflictData(conflictResult);
                    setLoading("");
                    return; // Modal handler calls onApplyUnitConflictResolutions
                  }

                  // No conflicts, expand directly. Expansion creates the clean
                  // names and flips is_generated on the silent-update ones, so
                  // report those two counts rather than its combined total.
                  setLoading("Expanding instances…");
                  await expandUnitInstances(savedProjectId);
                  const createdCount = conflictResult.clean?.length || 0;
                  const updatedCount = conflictResult.silentUpdates?.length || 0;
                  const parts = [];
                  if (createdCount > 0) parts.push(`${createdCount} created`);
                  if (updatedCount > 0) parts.push(`${updatedCount} updated`);
                  if (parts.length > 0) showToast(parts.join(', '));
                  await loadProjectIntoState(savedProjectId);
                  loadUnitInstances(savedProjectId);
                  setLoading("");
                } catch (e) {
                  setError(e.message);
                  setLoading("");
                }
              }}
              onUnitInstancesChange={() => loadUnitInstances(savedProjectId)}
              unitConnections={unitConnections}
              cmTypeVarCache={cmTypeVarCache}
              onLoadConnections={loadUnitTypeConnections}
              onSaveConnections={saveUnitConnectionsEditor}
            />
          )}
          {step === 5 && (
            <StepHierarchy hierarchy={hierarchy} setHierarchy={setHierarchy}
              instances={instances} setInstances={setInstances}
              savedProjectName={savedProjectName} />
          )}
          {step === 6 && !uiLoading && (
            <StepInstances instances={instances} cmtProfiles={cmtProfiles}
              userProjects={userProjects} savedProjectName={savedProjectName}
              savedProjectId={savedProjectId}
              hwControllers={hwControllers}
              hierarchy={hierarchy}
              compositeCmTypes={compositeCmTypes}
              addInstance={addInstance} removeInstance={removeInstance} removeInstances={removeInstances}
              updateInstance={updateInstance} updateInstanceRole={updateInstanceRole}
              addCompositeInstances={addCompositeInstances}
              ensureLoaded={ensureBlocksLoaded} loading={loading}
              generating={!!genProgress}
              saveProjectNow={saveProjectNow}
              onGenerate={handleGenerate}
              setError={setError}
              getCompositeCmType={(id) => getCompositeCmType(savedProjectId, id)}
              extractMemberConnections={extractMemberConnections}
              valveCommands={valveCommands}
              setInstances={setInstances}
              loadProjectIntoState={loadProjectIntoState} />
          )}
          {step === 7 && (
            <StepHWConfig
              projectId={savedProjectId}
              pendingHwMapping={pendingHwMapping}
              onPendingHwMappingConsumed={() => setPendingHwMapping(null)}
              userProjects={userProjects}
            />
          )}
          {step === 8 && (
            result ? (
              <StepOutput result={result} onBack={() => setStep(6)} />
            ) : (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--color-text-secondary)" }}>
                No XML generated yet. Go to the <b>Instances</b> step and click <b>Generate XML</b>.
              </div>
            )
          )}
          {step === 9 && (
            <StepSfcImport projectId={savedProjectId} />
          )}
        </div>

        {/* Toast notification */}
        {toast && (
          <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: "var(--sx-green-fill)", color: "var(--sx-on-color)",
              padding: "10px 20px", borderRadius: "var(--border-radius-md)", fontSize: 13, fontWeight: 500,
              boxShadow: "0 4px 12px rgba(0, 0, 40, 0.25)", zIndex: 1000 }}>
            <i className="ti ti-circle-check" style={{ marginRight: 6 }} />{toast}
          </div>
        )}

        {/* Unit-type expansion name conflicts — rendered at app root so it
            overlays whichever step is active. */}
        {unitInstanceConflictData && (
          <InstanceConflictModal
            conflicts={unitInstanceConflictData.conflicts}
            onResolve={onApplyUnitConflictResolutions}
            onCancel={() => setUnitInstanceConflictData(null)}
          />
        )}
      </div>
      </div>
    </GlobalLoadingProvider>
  );
}

// ── Step 0: Projects ─────────────────────────────────────────────────────────
function StepProjects({ loading, savedProjectName, savedProjectId, projectListVersion,
    userProjects, setUserProjects, instances, setInstances,
    projectConfig, onProjectConfigChange,
    userProjectConfigModal, setUserProjectConfigModal,
    userProjectConfigRefresh, setUserProjectConfigRefresh,
    onCreateProject, onLoadProject, onSaveAs, onSaveAsOpen, onSaveAsCancel, setError }) {
  const [projects, setProjects]   = useState([]);
  const [busy, setBusy]           = useState(false);
  const [creating, setCreating]   = useState(false);
  const [newName, setNewName]     = useState("");
  const [savingAs, setSavingAs]   = useState(false);   // Save As dialog open
  const [sortKey, setSortKey]     = useState("name");   // "name" | "updated_at"
  const [sortDir, setSortDir]     = useState("asc");     // "asc" | "desc"
  const hasActive = !!savedProjectName.trim();

  function toggleSort(key) {
    if (sortKey === key) { setSortDir(d => d === "asc" ? "desc" : "asc"); }
    else { setSortKey(key); setSortDir("asc"); }
  }

  const sortedProjects = [...projects].sort((a, b) => {
    let cmp;
    if (sortKey === "updated_at") {
      cmp = new Date(a.updated_at || 0) - new Date(b.updated_at || 0);
    } else {
      cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    }
    return sortDir === "asc" ? cmp : -cmp;
  });

  async function refresh() {
    try { setProjects(await listProjects()); }
    catch (e) { setError(e.message); }
  }
  useEffect(() => { refresh(); }, []);
  // Re-fetch the list whenever the active project name changes, or a save
  // completes — picks up the first auto-save of a newly created project
  // (which lands ~600ms after the name changes), and rename/overwrite cases.
  useEffect(() => { refresh(); }, [savedProjectName, projectListVersion]);

  async function handleDelete(p) {
    if (!window.confirm(`Delete project '${p.name}'?`)) return;
    setBusy(true);
    try { await deleteProject(p.id); await refresh(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function handleLoad(p) {
    setBusy(true);
    try { await onLoadProject(p.id); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function submitNew() {
    const name = newName.trim();
    if (!name) { setError("Project name required"); return; }
    if (projects.some(p => p.name === name)
          && !window.confirm(`A project named '${name}' already exists. Continuing will overwrite it on the next change. Proceed?`)) return;
    setCreating(false);
    setNewName("");
    onCreateProject(name);
  }

  function openSaveAs() {
    onSaveAsOpen();
    setSavingAs(true);
  }
  function closeSaveAs(saved) {
    setSavingAs(false);
    if (!saved) onSaveAsCancel();
  }

  // ── User-projects editor (only meaningful once a project is active) ──
  function addUserProject() {
    const next = `AS${String(userProjects.length + 1).padStart(2, "0")}`;
    setUserProjects([...userProjects, next]);
  }
  function updateUserProject(idx, value) {
    const old = userProjects[idx];
    const next = [...userProjects];
    next[idx] = value;
    setUserProjects(next);
    if (old && old !== value) {
        setInstances(prev => prev.map(i => i.userProject === old ? { ...i, userProject: value } : i));
    }
  }
  function removeUserProject(idx) {
    const removed = userProjects[idx];
    if (instances.some(i => i.userProject === removed)
          && !window.confirm(`Some instances are assigned to '${removed}'. Removing it will clear those assignments. Continue?`)) return;
    setUserProjects(userProjects.filter((_, i) => i !== idx));
    setInstances(prev => prev.map(i => i.userProject === removed ? { ...i, userProject: "" } : i));
  }

  return (
    <div>
        <div className="projects-header" style={{ background: "linear-gradient(110deg, #000028 0%, #000028 55%, #009999 100%)", borderRadius: "var(--border-radius-lg)", padding: "16px 24px", marginBottom: "24px" }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", position: "relative", zIndex: 1, gap: "16px" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", flex: 1, minWidth: 0 }}>
              <h2 style={{ fontFamily: "var(--font-sans)", fontWeight: 600, fontSize: "24px", lineHeight: 1.2, margin: "0", color: "var(--sx-on-color)" }}>Projects</h2>
              <p style={{ color: "#CCCCD4", fontSize: "14px", lineHeight: 1.5, margin: "0" }}>Resume a saved project or create a new one. Changes save automatically.</p>
            </div>
            {!creating && (
              <div style={{ display: "flex", gap: "8px", flexShrink: 0, marginTop: "2px" }}>
                <span title={hasActive ? "Save a copy of this project under a new name" : "Create or open a project first"}>
                  <Btn onClick={openSaveAs} disabled={busy || !hasActive} style={{ color: "var(--sx-on-color)", border: "1px solid rgb(255 255 255 / 0.6)", padding: "8px 16px", fontWeight: 600, fontSize: "13.5px", borderRadius: "2px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px", whiteSpace: "nowrap" }}>
                    <i className="ti ti-copy" /> Save As...
                  </Btn>
                </span>
                <Btn primary onClick={() => setCreating(true)} disabled={busy} style={{ background: "#00CCCC", color: "#000028", padding: "8px 16px", fontWeight: 600, fontSize: "13.5px", borderRadius: "2px", border: "none", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px", whiteSpace: "nowrap", boxShadow: "0 2px 8px rgba(0, 0, 40, 0.12)" }}>
                  <i className="ti ti-plus" /> New project
                </Btn>
              </div>
            )}
          </div>
        </div>

        <div className="card">
          {creating && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: "1rem",
                padding: "10px 12px", border: "0.5px solid var(--color-border-secondary)",
                borderRadius: "var(--border-radius-lg)", background: "var(--color-background-secondary)" }}>
              <label style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Project name:</label>
              <input value={newName} onChange={e => setNewName(e.target.value)} autoFocus
                placeholder="e.g. Plant_A"
                onKeyDown={e => { if (e.key === "Enter") submitNew(); if (e.key === "Escape") { setCreating(false); setNewName(""); } }}
                style={{ flex: 1, padding: "5px 10px", border: "0.5px solid var(--color-border-secondary)",
                  borderRadius: "var(--border-radius-md)", fontSize: 13,
                  background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
              <Btn primary onClick={submitNew}>Create</Btn>
              <Btn onClick={() => { setCreating(false); setNewName(""); }}>Cancel</Btn>
            </div>
          )}

          <SLabel text="Saved projects" />
        {projects.length === 0 ? (
          <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
              padding: "1.5rem", textAlign: "center", color: "var(--color-text-secondary)", fontSize: 13, marginBottom: "1.5rem" }}>
            No saved projects yet — create a new one above.
          </div>
        ) : (
          <div style={{ border: "1px solid rgb(var(--sx-ink) / 0.08)", borderRadius: "4px",
              overflow: "hidden", marginBottom: "1.5rem", background: "var(--sx-surface)",
              boxShadow: "0 1px 0 rgba(0, 0, 40, 0.02), 0 14px 30px -18px rgb(var(--sx-ink) / 0.18)" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 52px 52px 52px 180px 80px",
                padding: "12px 16px", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)",
                background: "var(--sx-surface-2)" }}>
              {["Name", "CM", "EM", "EPH", "Updated", ""].map((h, i) => {
                const key = h === "Name" ? "name" : h === "Updated" ? "updated_at" : null;
                const sortable = key != null;
                const active = sortable && sortKey === key;
                return (
                  <div key={i} onClick={sortable ? () => toggleSort(key) : undefined}
                    style={{ fontSize: 11, color: active ? "var(--sx-text)" : "var(--sx-text-secondary)",
                      fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
                      cursor: sortable ? "pointer" : "default", userSelect: "none",
                      display: "flex", alignItems: "center", gap: 4 }}>
                    {h}
                    {active && <span style={{ fontSize: 10 }}>{sortDir === "asc" ? "▲" : "▼"}</span>}
                  </div>
                );
              })}
            </div>
            {sortedProjects.map((p, idx) => {
              const active = p.name === savedProjectName;
              return (
                <div key={p.id} onClick={() => !active && handleLoad(p)}
                  style={{ display: "grid", gridTemplateColumns: "1fr 52px 52px 52px 180px 80px",
                    padding: "12px 16px", alignItems: "center",
                    cursor: active ? "default" : (busy ? "wait" : "pointer"),
                    background: active ? "var(--sx-surface-2)" : "transparent",
                    borderBottom: idx < sortedProjects.length - 1 ? "1px solid rgb(var(--sx-ink) / 0.08)" : "none",
                    transition: "background 0.2s ease" }}>
                  <div>
                    <div style={{ fontSize: 13, fontFamily: "var(--font-sans)", fontWeight: 500, color: "var(--sx-text)" }}>
                      {p.name}
                      {active && <span style={{ marginLeft: 8, fontSize: 10, padding: "2px 8px", borderRadius: 4,
                        background: "var(--sx-green-fill)", color: "var(--sx-on-color)", fontWeight: 500, fontFamily: "var(--font-sans)" }}>active</span>}
                    </div>
                    {p.comment && <div style={{ fontSize: 11, color: "var(--sx-text-secondary)", marginTop: 2 }}>{p.comment}</div>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--sx-text)" }}>{p.cm_count || 0}</div>
                  <div style={{ fontSize: 12, color: "var(--sx-text)" }}>{p.em_count || 0}</div>
                  <div style={{ fontSize: 12, color: "var(--sx-text)" }}>{p.eph_count || 0}</div>
                  <div style={{ fontSize: 11, color: "var(--sx-text-secondary)" }}>
                    {p.updated_at ? new Date(p.updated_at).toLocaleString() : "No updates"}
                  </div>
                  <button onClick={e => { e.stopPropagation(); handleDelete(p); }}
                    style={{ background: "transparent", border: "none", cursor: "pointer",
                      color: "var(--sx-text-secondary)", fontSize: 16, padding: 0, justifySelf: "end", transition: "color 0.2s ease" }}
                    onMouseEnter={e => e.target.style.color = "var(--sx-red)"}
                    onMouseLeave={e => e.target.style.color = "var(--sx-text-secondary)"}>
                    <i className="ti ti-trash" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {hasActive && (
          <>
            <SLabel text={`User projects · ${savedProjectName}`} top />
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 8 }}>
              One XML will be generated per user project (AS01.xml, AS02.xml, …).
            </div>

            {userProjects.length === 0 ? (
              <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
                  padding: "1.5rem", textAlign: "center", color: "var(--color-text-secondary)", fontSize: 13, marginBottom: "1rem" }}>
                No user projects yet — add one below
              </div>
            ) : (
              <div style={{ border: "1px solid rgb(var(--sx-ink) / 0.08)", borderRadius: "4px",
                  overflow: "hidden", marginBottom: "1rem", background: "var(--sx-surface)",
                  boxShadow: "0 1px 0 rgba(0, 0, 40, 0.02), 0 14px 30px -18px rgb(var(--sx-ink) / 0.18)" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 32px 32px",
                    padding: "12px 16px", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)",
                    background: "var(--sx-surface-2)" }}>
                  <div style={{ fontSize: 12, color: "var(--sx-text-secondary)", fontWeight: 600,
                    textTransform: "uppercase", letterSpacing: "0.04em" }}>User project name</div>
                  <div />
                  <div />
                </div>
                {userProjects.map((name, idx) => (
                  <div key={idx}
                      style={{ borderBottom: idx < userProjects.length - 1 ? "1px solid rgb(var(--sx-ink) / 0.08)" : "none" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 32px 32px",
                        padding: "12px 16px", alignItems: "center" }}>
                      <input value={name} onChange={e => updateUserProject(idx, e.target.value)}
                        style={{ width: "100%", padding: "6px 10px", border: "1px solid rgb(var(--sx-ink) / 0.08)",
                          borderRadius: "4px", fontSize: 12, fontFamily: "var(--font-mono)",
                          background: "var(--sx-surface)", color: "var(--sx-text)" }} />
                      <button onClick={() => {
                          if (savedProjectId == null) {
                            setError('Project is still saving — please wait a moment and try again.');
                            return;
                          }
                          setUserProjectConfigModal({ userProjectName: name, projectId: savedProjectId });
                        }}
                        style={{ background: "transparent", border: "none",
                          cursor: savedProjectId == null ? "default" : "pointer",
                          opacity: savedProjectId == null ? 0.4 : 1,
                          color: "var(--sx-text-secondary)", fontSize: 16, padding: 0, marginLeft: 6, transition: "color 0.2s ease" }}
                        onMouseEnter={e => savedProjectId != null && (e.target.style.color = "var(--sx-petrol-strong)")}
                        onMouseLeave={e => e.target.style.color = "var(--sx-text-secondary)"}
                        title={savedProjectId == null ? "Project is still saving…" : "Upload PCS7 Config"}>
                        <i className="ti ti-upload" />
                      </button>
                      <button onClick={() => removeUserProject(idx)}
                        style={{ background: "transparent", border: "none", cursor: "pointer",
                          color: "var(--sx-text-secondary)", fontSize: 16, padding: 0, marginLeft: 6, transition: "color 0.2s ease" }}
                        onMouseEnter={e => e.target.style.color = "var(--sx-red)"}
                        onMouseLeave={e => e.target.style.color = "var(--sx-text-secondary)"}>
                        <i className="ti ti-trash" />
                      </button>
                    </div>
                    <div style={{ padding: "0 16px 12px 16px" }}>
                      <Pcs7ConfigPanel
                        projectId={savedProjectId}
                        userProjectName={name}
                        refreshToken={userProjectConfigRefresh[name]}
                        setError={setError} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-start" }}>
              <Btn onClick={addUserProject}><i className="ti ti-plus" /> Add user project</Btn>
            </div>
          </>
          )}

          {loading && (
            <div style={{ textAlign: "center", marginTop: 12, fontSize: 13, color: "var(--color-text-secondary)" }}>
              {loading}
            </div>
          )}
        </div>

        {userProjectConfigModal && (
          <UserProjectConfigModal
            projectId={userProjectConfigModal.projectId}
            userProjectName={userProjectConfigModal.userProjectName}
            onClose={() => setUserProjectConfigModal(null)}
            onConfigSaved={(config) => {
              const savedName = config?.user_project || userProjectConfigModal.userProjectName;
              setUserProjectConfigRefresh(prev => ({ ...prev, [savedName]: (prev[savedName] || 0) + 1 }));
              setUserProjectConfigModal(null);
            }}
            onAddUserProject={(newName) => {
              if (!userProjects.includes(newName)) {
                setUserProjects([...userProjects, newName]);
              }
            }}
          />
        )}

        {savingAs && (
          <SaveAsProjectModal
            currentName={savedProjectName}
            neverSaved={savedProjectId == null}
            onSave={onSaveAs}
            onClose={closeSaveAs} />
        )}

        <Nimbus />
    </div>
  );
}

// ── Save As dialog ───────────────────────────────────────────────────────────
// Mirrors validateProjectName in backend/src/routes/projects.js (the server
// re-validates; this just gives instant feedback).
const PROJECT_NAME_MAX = 100;
// eslint-disable-next-line no-control-regex
const PROJECT_NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/;
function validateProjectName(raw) {
  const name = raw.trim();
  if (!name) return "Project name is required.";
  if (name.length > PROJECT_NAME_MAX) return `Project name must be at most ${PROJECT_NAME_MAX} characters.`;
  if (PROJECT_NAME_FORBIDDEN.test(name)) return 'Project name cannot contain \\ / : * ? " < > | or control characters.';
  return "";
}

// Steps: "name" (enter a name) → optional "confirm" (name exists: overwrite?) →
// saving. Cancel is available at every step except while the copy is being
// written — that's one server transaction which either completes or leaves
// nothing behind.
function SaveAsProjectModal({ currentName, neverSaved, onSave, onClose }) {
  const [name, setName]       = useState(currentName ? `${currentName} copy` : "");
  const [step, setStep]       = useState("name");    // "name" | "confirm"
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState("");
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.select(); }, []);
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape" && !saving) onClose(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onClose]);

  const trimmed = name.trim();
  const liveError = name ? validateProjectName(name) : "";

  async function submit(overwrite) {
    const invalid = validateProjectName(name);
    if (invalid) { setError(invalid); return; }
    if (!neverSaved && trimmed === currentName) {
      setError(`'${trimmed}' is the current project's name. Choose a different name.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(trimmed, { overwrite });
      onClose(true);
    } catch (e) {
      setSaving(false);
      if (e.code === "NAME_EXISTS") { setStep("confirm"); return; }
      setStep("name");
      // Coded errors (NAME_TAKEN, SAME_PROJECT, INVALID_NAME, NOT_FOUND, OPEN_FAILED)
      // already carry a user-facing message; the rest are permission/write errors.
      setError(e.code ? e.message
        : e.status === 401 || e.status === 403 ? `You don't have permission to save this project: ${e.message}`
        : `Could not save the copy: ${e.message}`);
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(false); }}>
      <div className="modal-content" role="dialog" aria-label="Save project as" style={{ width: 480 }}>
        <div className="modal-header">
          <h2>Save project as</h2>
          <button className="close-btn" onClick={() => onClose(false)} disabled={saving} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">
          {step === "name" ? (
            <>
              <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 12 }}>
                {neverSaved
                  ? "This project hasn't been saved yet. It will be saved under the name below."
                  : <>Saves a full copy of <b>{currentName}</b>, including unsaved changes, library, hardware and imports. The original is not changed. You'll switch to the copy afterwards.</>}
              </div>
              <label style={{ fontSize: 12, color: "var(--color-text-secondary)", display: "block", marginBottom: 4 }}>New project name</label>
              <input ref={inputRef} value={name} disabled={saving} autoFocus
                onChange={e => { setName(e.target.value); setError(""); }}
                onKeyDown={e => { if (e.key === "Enter" && !saving) submit(false); }}
                placeholder="e.g. Plant_A_v2" maxLength={PROJECT_NAME_MAX + 20}
                style={{ width: "100%", boxSizing: "border-box", padding: "6px 10px", border: `1px solid ${liveError ? "var(--sx-red-border)" : "var(--color-border-secondary)"}`,
                  borderRadius: "var(--border-radius-md)", fontSize: 13,
                  background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
              {liveError && !error && (
                <div style={{ fontSize: 12, color: "var(--sx-red-strong)", marginTop: 4 }}>{liveError}</div>
              )}
            </>
          ) : (
            <div style={{ fontSize: 13, lineHeight: 1.5 }}>
              A project named <b>{trimmed}</b> already exists. Overwrite it?
              <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 6 }}>
                The existing project will be moved to the trash (an administrator can restore it) and replaced by this copy.
              </div>
            </div>
          )}

          {error && (
            <div style={{ background: "var(--sx-red-bg)", border: "1px solid var(--sx-red-border)", borderRadius: "var(--border-radius-md)",
                padding: "8px 12px", marginTop: 12, fontSize: 13, color: "var(--sx-red-strong)" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, marginTop: 20 }}>
            {saving && <span style={{ fontSize: 12, color: "var(--color-text-secondary)", marginRight: "auto" }}>Saving copy…</span>}
            {step === "confirm" && !saving && (
              <Btn onClick={() => { setStep("name"); setError(""); }}>Choose another name</Btn>
            )}
            <Btn onClick={() => onClose(false)} disabled={saving}>Cancel</Btn>
            {step === "name"
              ? <Btn primary onClick={() => submit(false)} disabled={saving || !trimmed || !!liveError}>Save</Btn>
              : <Btn primary onClick={() => submit(true)} disabled={saving} style={{ background: "var(--sx-red)" }}>Overwrite</Btn>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── PCS7 Config Panel ────────────────────────────────────────────────────────
const PCS7_CONFIG_FIELDS = [
  { key: "project_name",    label: "Project Name"    },
  { key: "project_id_val",  label: "Project ID"      },
  { key: "process_cell",    label: "Process Cell"    },
  { key: "process_cell_id", label: "Process Cell ID" },
  { key: "export_user",     label: "Export User"     },
  { key: "unit_author",     label: "Unit Author"     },
];

function Pcs7ConfigPanel({ projectId, userProjectName, refreshToken, setError }) {
  const [expanded, setExpanded] = useState(false);
  const [config, setConfig]     = useState(null);
  const [devices, setDevices]   = useState([]);
  const [loaded, setLoaded]     = useState(false);
  const [draft, setDraft]       = useState(null);  // editing project-level fields
  const [deviceDraft, setDeviceDraft] = useState(null);  // editing a controller row { id, device_name, device_id, cpu_id }
  const [saving, setSaving]     = useState(false);
  const [deviceSaving, setDeviceSaving] = useState(false);
  const [parseMsg, setParseMsg] = useState("");
  const fileRef = useRef(null);

  const hasConfig = config && Object.values(config).some(v => v && typeof v === "string" && v.length > 0);

  async function loadConfig() {
    if (!projectId || !userProjectName) return;
    try {
      const c = await getUserProjectConfig(projectId, userProjectName);
      setConfig(c);
      setDevices(c?.devices || []);
    } catch (e) { setError(e.message); }
    finally { setLoaded(true); }
  }

  // Load once expanded, and re-load whenever the upload modal saves a config
  // for this user project (refreshToken bump) or the target user project changes.
  useEffect(() => {
    if (expanded) loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, projectId, userProjectName, refreshToken]);

  function startEdit() {
    setDraft(PCS7_CONFIG_FIELDS.reduce((acc, f) => ({ ...acc, [f.key]: config?.[f.key] || "" }), {}));
  }
  function cancelEdit() { setDraft(null); }

  async function handleSave() {
    if (!projectId || !draft) return;
    setSaving(true);
    try {
        const saved = await saveUserProjectConfig(projectId, userProjectName, draft);
        setConfig(saved);
        setDraft(null);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function handleParseXml(e) {
    const file = e.target.files?.[0];
    if (!file || !projectId) return;
    setParseMsg("Parsing…");
    try {
        const response = await parseUserProjectXml(projectId, userProjectName, file);
        if (response.warning) {
          setParseMsg(`Project Name in XML ('${response.extractedName}') does not match '${userProjectName}' — use the upload button to resolve.`);
        } else {
          setConfig(response.config);
          setDevices(response.devices || []);
          setParseMsg(response.missing?.length
            ? `Loaded. Not found in XML: ${response.missing.join(", ")}`
            : "All fields extracted successfully.");
        }
    } catch (err) {
        setError(err.message);
        setParseMsg("");
    } finally {
        e.target.value = "";
    }
  }

  async function handleAddDevice() {
    if (!projectId || !deviceDraft?.device_name?.trim()) return;
    setDeviceSaving(true);
    try {
      const response = await addUserProjectDevice(projectId, userProjectName, {
        device_name: deviceDraft.device_name.trim(),
        device_id: deviceDraft.device_id || null,
        cpu_id: deviceDraft.cpu_id || null,
      });
      setDevices(response.devices || []);
      setDeviceDraft(null);
    } catch (e) { setError(e.message); }
    finally { setDeviceSaving(false); }
  }

  async function handleUpdateDevice(deviceId) {
    if (!projectId || !deviceDraft?.device_name?.trim() || deviceDraft.id !== deviceId) return;
    setDeviceSaving(true);
    try {
      const response = await updateUserProjectDevice(projectId, userProjectName, deviceId, {
        device_name: deviceDraft.device_name.trim(),
        device_id: deviceDraft.device_id || null,
        cpu_id: deviceDraft.cpu_id || null,
      });
      setDevices(response.devices || []);
      setDeviceDraft(null);
    } catch (e) { setError(e.message); }
    finally { setDeviceSaving(false); }
  }

  async function handleDeleteDevice(deviceId) {
    if (!projectId) return;
    if (!window.confirm('Delete this controller?')) return;
    setDeviceSaving(true);
    try {
      const response = await deleteUserProjectDevice(projectId, userProjectName, deviceId);
      setDevices(response.devices || []);
      if (deviceDraft?.id === deviceId) setDeviceDraft(null);
    } catch (e) { setError(e.message); }
    finally { setDeviceSaving(false); }
  }

  if (!projectId) return null;

  return (
    <div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <button onClick={() => setExpanded(x => !x)}
            style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: "none",
              cursor: "pointer", padding: 0, fontSize: 13, fontWeight: 500,
              color: "var(--color-text-primary)" }}>
            <i className={`ti ti-chevron-${expanded ? "down" : "right"}`} style={{ fontSize: 12 }} />
            PCS7 Project Config
            {loaded && hasConfig && !expanded && (
              <span style={{ fontSize: 11, marginLeft: 4, color: "var(--color-text-secondary)", fontWeight: 400 }}>
                ({config.project_name || config.device_name || "configured"})
              </span>
            )}
            {loaded && !hasConfig && !expanded && (
              <span style={{ fontSize: 11, marginLeft: 4, color: "var(--sx-orange)", fontWeight: 400 }}>
                — using default IDs
              </span>
            )}
          </button>
        </div>

        {expanded && (
          <div style={{ border: "0.5px solid var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
              padding: "12px 14px", background: "var(--color-background-secondary)" }}>
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 10 }}>
              Upload a PCS7 SimaticML export to fill in hardware IDs for <strong>{userProjectName}</strong> automatically,
              or edit fields manually. These IDs are written into the generated XML for this user project.
            </div>

            {/* Upload row */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <input ref={fileRef} type="file" accept=".xml,.XML" style={{ display: "none" }}
                onChange={handleParseXml} />
              <Btn onClick={() => fileRef.current?.click()}>
                <i className="ti ti-upload" /> Upload PCS7 XML
              </Btn>
              {parseMsg && (
                <span style={{ fontSize: 12, color: parseMsg.includes("Not found") || parseMsg.includes("does not match") ? "var(--sx-orange)" : "var(--sx-green-strong)" }}>
                  {parseMsg}
                </span>
              )}
            </div>

            {/* Controllers table (always visible, even while editing project fields) */}
            {devices.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", marginBottom: 6 }}>
                  Controllers ({devices.length})
                </div>
                <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)",
                    overflow: "hidden", marginBottom: 8 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr 1.6fr 60px",
                      background: "var(--color-background-secondary)",
                      borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                    {["Device Name", "Device ID", "CPU ID", ""].map(h => (
                      <div key={h} style={{ padding: "5px 10px", fontSize: 12, fontWeight: 500,
                          color: "var(--color-text-secondary)" }}>
                        {h}
                      </div>
                    ))}
                  </div>
                  {devices.map((d, idx) => {
                    const isEditing = deviceDraft?.id === d.id;
                    return (
                      <div key={d.id ?? d.device_id ?? idx} style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr 1.6fr 60px",
                          borderBottom: idx < devices.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none", alignItems: "center" }}>
                        <div style={{ padding: "5px 10px", fontSize: 12, fontFamily: "var(--font-mono)",
                            borderLeft: idx > 0 ? "0.5px solid var(--color-border-tertiary)" : "none" }}>
                          {isEditing ? (
                            <input value={deviceDraft.device_name || ""} onChange={e => setDeviceDraft(d => ({ ...d, device_name: e.target.value }))}
                              style={{ width: "100%", padding: "2px 4px", fontSize: 12, fontFamily: "var(--font-mono)",
                                border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                                background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                          ) : (
                            <span style={{ color: "var(--color-text-primary)" }}>
                              {d.device_name || <em style={{ color: "var(--color-text-secondary)" }}>— default</em>}
                            </span>
                          )}
                        </div>
                        <div style={{ padding: "5px 10px", fontSize: 12, fontFamily: "var(--font-mono)",
                            borderLeft: "0.5px solid var(--color-border-tertiary)" }}>
                          {isEditing ? (
                            <input value={deviceDraft.device_id || ""} onChange={e => setDeviceDraft(d => ({ ...d, device_id: e.target.value }))}
                              style={{ width: "100%", padding: "2px 4px", fontSize: 12, fontFamily: "var(--font-mono)",
                                border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                                background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                          ) : (
                            <span style={{ color: "var(--color-text-primary)" }}>
                              {d.device_id || <em style={{ color: "var(--color-text-secondary)" }}>— default</em>}
                            </span>
                          )}
                        </div>
                        <div style={{ padding: "5px 10px", fontSize: 12, fontFamily: "var(--font-mono)",
                            borderLeft: "0.5px solid var(--color-border-tertiary)" }}>
                          {isEditing ? (
                            <input value={deviceDraft.cpu_id || ""} onChange={e => setDeviceDraft(d => ({ ...d, cpu_id: e.target.value }))}
                              style={{ width: "100%", padding: "2px 4px", fontSize: 12, fontFamily: "var(--font-mono)",
                                border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                                background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                          ) : (
                            <span style={{ color: "var(--color-text-primary)" }}>
                              {d.cpu_id || <em style={{ color: "var(--color-text-secondary)" }}>— default</em>}
                            </span>
                          )}
                        </div>
                        <div style={{ padding: "5px 8px", fontSize: 12, display: "flex", gap: 4, justifyContent: "center",
                            borderLeft: "0.5px solid var(--color-border-tertiary)" }}>
                          {isEditing ? (
                            <>
                              <button onClick={() => handleUpdateDevice(d.id)} disabled={deviceSaving}
                                style={{ background: "transparent", border: "none", cursor: deviceSaving ? "default" : "pointer",
                                  color: deviceSaving ? "var(--sx-text-disabled)" : "var(--sx-green-strong)", fontSize: 14, padding: 0 }}
                                title="Save">
                                <i className="ti ti-check" />
                              </button>
                              <button onClick={() => setDeviceDraft(null)} disabled={deviceSaving}
                                style={{ background: "transparent", border: "none", cursor: deviceSaving ? "default" : "pointer",
                                  color: deviceSaving ? "var(--sx-text-disabled)" : "var(--sx-text-secondary)", fontSize: 14, padding: 0 }}
                                title="Cancel">
                                <i className="ti ti-x" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button onClick={() => setDeviceDraft({ id: d.id, device_name: d.device_name || "", device_id: d.device_id || "", cpu_id: d.cpu_id || "" })}
                                style={{ background: "transparent", border: "none", cursor: "pointer",
                                  color: "var(--sx-petrol-strong)", fontSize: 14, padding: 0, transition: "color 0.2s" }}
                                onMouseEnter={e => e.target.style.color = "var(--sx-petrol-strong)"}
                                onMouseLeave={e => e.target.style.color = "var(--sx-petrol-strong)"}
                                title="Edit">
                                <i className="ti ti-pencil" />
                              </button>
                              <button onClick={() => handleDeleteDevice(d.id)}
                                style={{ background: "transparent", border: "none", cursor: "pointer",
                                  color: "var(--sx-text-secondary)", fontSize: 14, padding: 0, transition: "color 0.2s" }}
                                onMouseEnter={e => e.target.style.color = "var(--sx-red)"}
                                onMouseLeave={e => e.target.style.color = "var(--sx-text-secondary)"}
                                title="Delete">
                                <i className="ti ti-trash" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Add controller inline form */}
            {deviceDraft?.id === null ? (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", marginBottom: 6 }}>
                  New Controller
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <input placeholder="Device Name" value={deviceDraft.device_name || ""} onChange={e => setDeviceDraft(d => ({ ...d, device_name: e.target.value }))}
                    style={{ flex: 1, padding: "6px 8px", fontSize: 12, fontFamily: "var(--font-mono)",
                      border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                      background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                  <input placeholder="Device ID" value={deviceDraft.device_id || ""} onChange={e => setDeviceDraft(d => ({ ...d, device_id: e.target.value }))}
                    style={{ flex: 1.2, padding: "6px 8px", fontSize: 12, fontFamily: "var(--font-mono)",
                      border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                      background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                  <input placeholder="CPU ID" value={deviceDraft.cpu_id || ""} onChange={e => setDeviceDraft(d => ({ ...d, cpu_id: e.target.value }))}
                    style={{ flex: 1.2, padding: "6px 8px", fontSize: 12, fontFamily: "var(--font-mono)",
                      border: "0.5px solid var(--color-border-secondary)", borderRadius: "3px",
                      background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                  <Btn primary onClick={handleAddDevice} disabled={deviceSaving}>
                    {deviceSaving ? "…" : "Add"}
                  </Btn>
                  <Btn onClick={() => setDeviceDraft(null)}>Cancel</Btn>
                </div>
              </div>
            ) : (
              <Btn onClick={() => setDeviceDraft({ id: null, device_name: "", device_id: "", cpu_id: "" })} style={{ marginBottom: 12 }}>
                <i className="ti ti-plus" /> Add Controller
              </Btn>
            )}

            {/* Project-level fields table */}
            {draft ? (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "160px 1fr",
                    border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)",
                    overflow: "hidden", marginBottom: 10 }}>
                  {PCS7_CONFIG_FIELDS.map((f, idx) => (
                    <React.Fragment key={f.key}>
                      <div style={{ padding: "5px 10px", fontSize: 12,
                          color: "var(--color-text-secondary)", fontWeight: 500,
                          background: "var(--color-background-secondary)",
                          borderBottom: idx < PCS7_CONFIG_FIELDS.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none" }}>
                        {f.label}
                      </div>
                      <div style={{ padding: "3px 8px",
                          borderLeft: "0.5px solid var(--color-border-tertiary)",
                          borderBottom: idx < PCS7_CONFIG_FIELDS.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none" }}>
                        <input value={draft[f.key] || ""} onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))}
                          style={{ width: "100%", padding: "3px 6px", fontSize: 12, fontFamily: "var(--font-mono)",
                            border: "0.5px solid var(--color-border-secondary)", borderRadius: "var(--border-radius-sm)",
                            background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                      </div>
                    </React.Fragment>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <Btn primary onClick={handleSave} disabled={saving}>
                    {saving ? "Saving…" : "Save"}
                  </Btn>
                  <Btn onClick={cancelEdit}>Cancel</Btn>
                </div>
              </>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "160px 1fr",
                    border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)",
                    overflow: "hidden", marginBottom: 10 }}>
                  {PCS7_CONFIG_FIELDS.map((f, idx) => {
                    const val = config?.[f.key];
                    return (
                      <React.Fragment key={f.key}>
                        <div style={{ padding: "5px 10px", fontSize: 12,
                            color: "var(--color-text-secondary)", fontWeight: 500,
                            background: "var(--color-background-secondary)",
                            borderBottom: idx < PCS7_CONFIG_FIELDS.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none" }}>
                          {f.label}
                        </div>
                        <div style={{ padding: "5px 10px", fontSize: 12, fontFamily: "var(--font-mono)",
                            color: val ? "var(--color-text-primary)" : "var(--color-text-secondary)",
                            borderLeft: "0.5px solid var(--color-border-tertiary)",
                            borderBottom: idx < PCS7_CONFIG_FIELDS.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none" }}>
                          {val || <em style={{ fontStyle: "italic" }}>— default</em>}
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>

                <Btn onClick={startEdit}><i className="ti ti-edit" /> Edit</Btn>
              </>
            )}
          </div>
        )}
    </div>
  );
}

// ── Step 2: Library ──────────────────────────────────────────────────────────
const LIBRARY_SUBTABS = [
  { key: "upload",    label: "Upload Library"       },
  { key: "config",    label: "Type Configuration"   },
  { key: "composite", label: "Composite CM Types"   },
  { key: "commands",  label: "Mode Commands"        },
  { key: "exportimport", label: "Export / Import"   },
  { key: "audit",     label: "Audit Log"            },
];

// UI-only: remember the last selected row of each Library sub-tab, per project,
// so returning to a tab restores (and scrolls to) the previous selection.
const libSelKey = (projectId, tab) => `s88x_lib_sel_${projectId ?? "none"}_${tab}`;
function readLibSel(projectId, tab) {
  try { return localStorage.getItem(libSelKey(projectId, tab)); } catch { return null; }
}
function writeLibSel(projectId, tab, value) {
  try { if (value != null && value !== "") localStorage.setItem(libSelKey(projectId, tab), String(value)); } catch { /* storage unavailable */ }
}

function StepLibrary({ libStatus, loading, onUpload, cmtProfiles, ensureLoaded, toggleBlock, onDelete, onVarDefaultChange, onVarValidChange, onCompositesChange, onToggleConditional, valveCommands, onValveCommandsChange, onLibraryImported, projectId }) {
  const [libSubTab, setLibSubTab] = useState("upload");

  return (
    <div>
        {/* Sub-tab bar */}
        <div style={{ display: "flex", borderBottom: "0.5px solid var(--color-border-tertiary)", marginBottom: "1.5rem" }}>
          {LIBRARY_SUBTABS.map(t => {
            const active = libSubTab === t.key;
            return (
              <button key={t.key} onClick={() => setLibSubTab(t.key)}
                style={{ padding: "7px 18px", border: "none", background: "transparent",
                  cursor: "pointer", fontSize: '1rem', fontWeight: active ? 600 : 400,
                  color: active ? "var(--color-text-primary)" : "var(--color-text-secondary)",
                  borderBottom: active ? "2px solid var(--color-text-primary)" : "2px solid transparent",
                  marginBottom: -1 }}>
                {t.label}
              </button>
            );
          })}
        </div>

        {libSubTab === "upload" && (
          <LibraryUploadPanel
            libStatus={libStatus} loading={loading} onUpload={onUpload} />
        )}
        {libSubTab === "config" && (
          <CmtPanel
            cmtProfiles={cmtProfiles} ensureLoaded={ensureLoaded}
            toggleBlock={toggleBlock} onDelete={onDelete}
            onToggleConditional={onToggleConditional}
            onVarDefaultChange={onVarDefaultChange}
            onVarValidChange={onVarValidChange}
            projectId={projectId} />
        )}
        {libSubTab === "composite" && (
          <CompositeCmPanel cmtProfiles={cmtProfiles} ensureLoaded={ensureLoaded} onCompositesChange={onCompositesChange} valveCommands={valveCommands} projectId={projectId} />
        )}
        {libSubTab === "commands" && (
          <ModeCommandsPanel valveCommands={valveCommands} onValveCommandsChange={onValveCommandsChange} />
        )}
        {libSubTab === "exportimport" && (
          <LibraryExportImportPanel onImported={onLibraryImported} projectId={projectId} />
        )}
        {libSubTab === "audit" && (
          <LibraryAuditLog projectId={projectId} />
        )}
    </div>
  );
}

// ── Upload Library sub-tab ────────────────────────────────────────────────────
function LibraryUploadPanel({ libStatus, loading, onUpload }) {
  const fileRef = useRef();
  const loaded  = libStatus?.cm_count > 0;

  return (
    <div>
        {loaded && (
          <div style={{ background: "var(--sx-green-bg)", border: "1px solid var(--sx-green-border)", borderRadius: "var(--border-radius-md)",
              padding: "10px 14px", marginBottom: "1rem" }}>
            <span style={{ fontWeight: 500, color: "var(--sx-green-strong)" }}>
              ✓ Library loaded — {libStatus.cm_count} CM/EM/EPH types
            </span>
            <span style={{ fontSize: 12, color: "var(--sx-green-strong)", marginLeft: 10 }}>
              Last updated: {new Date(libStatus.last_loaded).toLocaleString()}
            </span>
          </div>
        )}
        <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
            padding: "2.5rem 2rem", textAlign: "center", cursor: "pointer" }}
          onClick={() => fileRef.current?.click()}
          onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) onUpload(f); }}>
          <i className="ti ti-file-code" style={{ fontSize: 32, color: "var(--color-text-secondary)", display: "block", marginBottom: 12 }} />
          <div style={{ fontSize: '1rem', fontWeight: 600 }}>{loaded ? "Reload Library .XML" : "Drop Library .XML here"}</div>
          <div style={{ fontSize: 13, color: "var(--color-text-secondary)", marginTop: 4 }}>
            {loaded ? "Upload a new version to replace the current library" : "Parsed once and stored in database — never needed again"}
          </div>
        </div>
        <input ref={fileRef} type="file" accept=".xml,.XML" style={{ display: "none" }}
          onChange={e => e.target.files[0] && onUpload(e.target.files[0])} />
        {loading && (
          <div style={{ textAlign: "center", marginTop: 12, fontSize: 13, color: "var(--color-text-secondary)" }}>
            {loading}
          </div>
        )}
    </div>
  );
}

// ── Type Configuration sub-tab ────────────────────────────────────────────────
const LIB_TABS = [
  { key: "all", label: "All" },
  { key: "ControlModule",   label: "CMT" },
  { key: "EquipmentModule", label: "EMT" },
  { key: "EquipmentPhase",  label: "EPH" },
];

const DETAIL_TABS = [
  { key: "blocks",  label: "Blocks"  },
  { key: "inputs",  label: "Inputs"  },
  { key: "outputs", label: "Outputs" },
];

function CmtPanel({ cmtProfiles, ensureLoaded, toggleBlock, onDelete, onVarDefaultChange, onVarValidChange, onToggleConditional, projectId }) {
  const [search, setSearch]         = useState("");
  const [libTab, setLibTab]         = useState("all");
  const [selected, setSelected]     = useState(() => {
    const saved = readLibSel(projectId, "config");
    return cmtProfiles.some(p => p.id === saved) ? saved : (cmtProfiles[0]?.id || "");
  });
  const [loadingBlocks, setLoading] = useState(false);
  const [detailTab, setDetailTab]   = useState("blocks");

  const byType = libTab === "all"
    ? cmtProfiles
    : cmtProfiles.filter(p => p.libType === libTab);
  const filtered = byType.filter(p => p.cmType.toLowerCase().includes(search.toLowerCase()));
  const profile  = cmtProfiles.find(p => p.id === selected);

  // Measure the selected row itself rather than extrapolating from row 0.
  // Row heights are not guaranteed uniform (the second line is conditional),
  // so `idx * rowHeight` drifts further down the list; offsetTop does not.
  const rowRef = useRef(null);
  const [glider, setGlider] = useState({ top: 0, height: 44 });
  const selectedIdx = filtered.findIndex(p => p.id === selected);
  const scrolledToSelRef = useRef(false);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    // First time the selected row exists, bring the restored selection into view.
    if (!scrolledToSelRef.current) {
      scrolledToSelRef.current = true;
      el.scrollIntoView({ block: "nearest" });
    }
    setGlider(prev =>
      prev.top === el.offsetTop && prev.height === el.offsetHeight
        ? prev
        : { top: el.offsetTop, height: el.offsetHeight });
  });

  async function selectCM(id) {
    setSelected(id);
    const p = cmtProfiles.find(x => x.id === id);
    if (!p?.subBlocks) {
        setLoading(true);
        await ensureLoaded(id);
        setLoading(false);
    }
  }

  useEffect(() => {
    if (selected) selectCM(selected);
  }, []);

  // Profiles may arrive after mount: fall back to the remembered (or first) type.
  useEffect(() => {
    if (selected || !cmtProfiles.length) return;
    const saved = readLibSel(projectId, "config");
    selectCM(cmtProfiles.some(p => p.id === saved) ? saved : cmtProfiles[0].id);
  }, [cmtProfiles.length]);

  useEffect(() => { writeLibSel(projectId, "config", selected); }, [selected, projectId]);

  const reqBlocks = profile?.subBlocks?.filter(b => !b.optional) || [];
  const optBlocks = profile?.subBlocks?.filter(b => b.optional)  || [];

  const allVars = profile?.subBlocks?.flatMap(b =>
    b.vars.map(v => ({ ...v, blockName: b.name }))
  ) || [];
  const inputVars  = allVars.filter(v => /input/i.test(v.dir));
  const outputVars = allVars.filter(v => /output/i.test(v.dir));

  if (!cmtProfiles.length) {
    return (
        <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
            padding: "2.5rem", textAlign: "center", color: "var(--color-text-secondary)", fontSize: 13 }}>
          No library loaded — upload SIE_LIB.XML first.
        </div>
    );
  }

  return (
    <div>
        <div style={{ marginBottom: "1rem" }}>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 4 }}>CMT block configuration</div>
          <div style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
            Toggle optional blocks per CM type. Data is loaded from the database.
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "25% 1fr", gridTemplateRows: "minmax(0, 1fr)", gap: 12, height: "calc(100vh - 248px)" }}>
          {/* CM list */}
          <div style={{ border: "1px solid rgb(var(--sx-ink) / 0.08)", borderRadius: "4px", overflow: "hidden", display: "flex", flexDirection: "column", background: "var(--sx-surface-2)", boxShadow: "0 1px 0 rgba(0, 0, 40, 0.02), 0 14px 30px -18px rgb(var(--sx-ink) / 0.18)" }}>
            <div style={{ display: "flex", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)", background: "var(--sx-surface-2)", flexShrink: 0 }}>
              {LIB_TABS.map(t => {
                const count = t.key === "all"
                  ? cmtProfiles.length
                  : cmtProfiles.filter(p => p.libType === t.key).length;
                const active = libTab === t.key;
                return (
                  <button key={t.key} onClick={() => setLibTab(t.key)}
                    style={{ flex: 1, padding: "8px 12px", border: "none", background: "transparent",
                      cursor: "pointer", fontSize: 12, fontWeight: active ? 600 : 400,
                      color: active ? "var(--sx-text)" : "var(--sx-text-secondary)",
                      borderBottom: active ? "2px solid var(--sx-petrol)" : "2px solid transparent",
                      marginBottom: -1 }}>
                    {t.label}
                    <span style={{ marginLeft: 3, fontSize: 10, opacity: 0.7 }}>({count})</span>
                  </button>
                );
              })}
            </div>
            <div style={{ padding: "8px 12px", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)", flexShrink: 0 }}>
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter CMs…"
                style={{ width: "100%", padding: "6px 10px", border: "1px solid rgb(var(--sx-ink) / 0.08)",
                  borderRadius: "4px", fontSize: 12,
                  background: "var(--sx-surface)", color: "var(--sx-text)" }} />
            </div>
            {/* The scroll lives on the outer div; the glass group inside it is the
                positioning context, so the absolutely-positioned glider scrolls
                with the rows instead of staying pinned to the viewport. */}
            <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
              {filtered.length === 0 ? (
                <div style={{ padding: "1rem", fontSize: 12, color: "var(--sx-text-secondary)", textAlign: "center" }}>
                  No CM types found
                </div>
              ) : (
                <div className="glass-radio-group-vertical">
                  {selectedIdx >= 0 && (
                    <div className="glass-glider-vertical" style={{
                      height: glider.height,
                      transform: `translateY(${glider.top}px)`,
                    }} />
                  )}
                  {filtered.map((p, idx) => {
                    const optOn = p.enabledBlocks?.filter(b => p.subBlocks?.find(s => s.name === b && s.optional)).length || 0;
                    return (
                      <Fragment key={p.id}>
                        <input
                          type="radio"
                          id={`cm-${p.id}`}
                          name="cm-type"
                          checked={selected === p.id}
                          onChange={() => selectCM(p.id)} />
                        <label ref={selected === p.id ? rowRef : undefined}
                          htmlFor={`cm-${p.id}`}
                          style={{ justifyContent: "space-between" }}>
                          <div className="glass-label-text" title={p.cmType} style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 500, fontFamily: "var(--font-sans)", color: "inherit", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.cmType}</div>
                            <div style={{ fontSize: 11, color: "currentColor", marginTop: 2, opacity: 0.7, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {p.subBlocks ? `${optOn}/${p.optionalBlocks} optional on` : `${p.optionalBlocks} optional`}
                            </div>
                          </div>
                          {selected === p.id && onDelete && (
                            <span onClick={e => { e.preventDefault(); e.stopPropagation(); onDelete(p.cmType); }}
                              className="io-import-icon-delete" title="Remove from library"
                              style={{ cursor: "pointer", padding: "2px 4px",
                                color: "var(--sx-text-secondary)", fontSize: 13, lineHeight: 1, flexShrink: 0,
                                transition: "color 0.15s ease" }}
                              onMouseEnter={e => e.currentTarget.style.color = "var(--sx-red)"}
                              onMouseLeave={e => e.currentTarget.style.color = "var(--sx-text-secondary)"}>
                              <i className="ti ti-trash" />
                            </span>
                          )}
                        </label>
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Detail panel with sub-tabs */}
          <div style={{ border: "1px solid rgb(var(--sx-ink) / 0.08)", borderRadius: "4px",
              display: "flex", flexDirection: "column", background: "var(--sx-surface-2)", boxShadow: "0 1px 0 rgba(0, 0, 40, 0.02), 0 14px 30px -18px rgb(var(--sx-ink) / 0.18)" }}>
            <div style={{ display: "flex", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)",
                background: "var(--sx-surface-2)", borderRadius: "4px 4px 0 0",
                flexShrink: 0 }}>
              {DETAIL_TABS.map(t => {
                const count = t.key === "blocks"
                  ? (profile?.subBlocks?.length ?? 0)
                  : t.key === "inputs" ? inputVars.length : outputVars.length;
                const active = detailTab === t.key;
                return (
                  <button key={t.key} onClick={() => setDetailTab(t.key)}
                    style={{ padding: "10px 16px", border: "none", background: "transparent",
                      cursor: "pointer", fontSize: 12, fontWeight: active ? 600 : 400,
                      color: active ? "var(--sx-text)" : "var(--sx-text-secondary)",
                      textTransform: "uppercase", letterSpacing: "0.04em",
                      borderBottom: active ? "2px solid var(--sx-petrol)" : "2px solid transparent",
                      marginBottom: -1 }}>
                    {t.label}
                    {profile?.subBlocks && (
                      <span style={{ marginLeft: 4, fontSize: 10, opacity: 0.7 }}>({count})</span>
                    )}
                  </button>
                );
              })}
            </div>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflowY: "auto", padding: "1rem 1.25rem" }}>
              {loadingBlocks ? (
                <div style={{ color: "var(--color-text-secondary)", fontSize: 13, padding: "1rem 1.25rem" }}>Loading…</div>
              ) : !profile?.subBlocks ? (
                <div style={{ color: "var(--color-text-secondary)", fontSize: 13, padding: "1rem 1.25rem" }}>Select a CM type</div>
              ) : (
                <>
                  {detailTab === "blocks" && (
                    <>
                      <div style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 2 }}>{profile.cmType}</div>
                      <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: "1rem" }}>
                        {profile.comment}{profile.samplingTime ? ` · ${profile.samplingTime} ms` : ""}
                      </div>
                      <SLabel text={`Required (${reqBlocks.length})`} />
                      {reqBlocks.map(b => <BlockRow key={b.name} block={b} on={true} required={true} onToggle={() => {}} onToggleConditional={onToggleConditional} />)}
                      <SLabel text={`Optional (${optBlocks.length})`} top />
                      {optBlocks.map(b => (
                        <BlockRow key={b.name} block={b} on={profile.enabledBlocks?.includes(b.name)}
                          required={false} onToggle={() => toggleBlock(profile.id, b.name)} onToggleConditional={onToggleConditional} />
                      ))}
                    </>
                  )}
                  {(detailTab === "inputs" || detailTab === "outputs") && (
                    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                      <div style={{ padding: "10px 0", borderBottom: "1px solid rgb(var(--sx-ink) / 0.08)", fontSize: 12, fontWeight: 600, flexShrink: 0, color: "var(--sx-text-secondary)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                        {detailTab === "inputs" ? "Input Parameters" : "Output Parameters"}
                      </div>
                      <div style={{ flex: 1, minHeight: 0 }}>
                        <VarTableErrorBoundary key={`${profile.id}-${detailTab}`}>
                          <VarTable
                            vars={detailTab === "inputs" ? inputVars : outputVars}
                            cmTypeName={profile.id}
                            projectId={projectId}
                            editable={detailTab === "inputs"}
                            showValid={true}
                            onVarDefaultChange={(varId, newVal) => onVarDefaultChange?.(profile.id, varId, newVal)}
                            onVarValidChange={(varId, isValid) => onVarValidChange?.(profile.id, varId, isValid)} />
                        </VarTableErrorBoundary>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
    </div>
  );
}

class VarTableErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error("VarTable crashed:", error, info); }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: "1rem 1.25rem", color: "var(--sx-red)", fontSize: 12, fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap" }}>
          Error rendering parameters:{"\n"}{String(this.state.error?.message || this.state.error)}
        </div>
      );
    }
    return this.props.children;
  }
}

function VarTable({ vars: varsProp, cmTypeName, projectId, editable, showValid, onVarDefaultChange, onVarValidChange }) {
  const gridRef = useRef(null);
  const [validSaving, setValidSaving] = useState({});
  const draftsRef = useRef({});

  // Rows marked "valid for wiring" float to the top so the highlighted
  // selection is always visible without the user having to scroll for it.
  const vars = useMemo(() => {
    if (!varsProp || !varsProp.length) return varsProp;
    const valid = varsProp.filter(v => v.isValid);
    const rest = varsProp.filter(v => !v.isValid);
    return [...valid, ...rest];
  }, [varsProp]);

  const varsRef = useRef(vars);
  varsRef.current = vars;

  if (!vars || !vars.length) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", fontSize: 13, color: "var(--color-text-secondary)" }}>
        No parameters found.
      </div>
    );
  }

  async function commitVal(v, newVal) {
    delete draftsRef.current[v.id];
    if (newVal === (v.val || "")) return;
    try {
        console.log(`[VarTable] Saving var ${v.id} (${v.name}) in ${cmTypeName}: "${v.val}" → "${newVal}"`);
        const result = await patchVarDefault(projectId, cmTypeName, v.id, newVal);
        console.log(`[VarTable] Save successful:`, result);
        onVarDefaultChange?.(v.id, newVal);
    } catch (err) {
        console.error(`[VarTable] Failed to save default value for var ${v.id}:`, err.message);
    }
  }

  useEffect(() => {
    function flushDrafts() {
      const pending = draftsRef.current;
      const byId = new Map(varsRef.current.map(v => [v.id, v]));
      for (const id of Object.keys(pending)) {
        const v = byId.get(Number(id)) || byId.get(id);
        if (v) commitVal(v, pending[id]);
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") flushDrafts();
    }
    window.addEventListener("blur", flushDrafts);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", flushDrafts);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cmTypeName]);

  async function toggleValid(v) {
    if (!v.id) return;
    const next = !v.isValid;
    setValidSaving(s => ({ ...s, [v.id]: true }));
    try {
        await patchVarValid(projectId, cmTypeName, v.id, next);
        onVarValidChange?.(v.id, next);
    } catch (_) {}
    finally { setValidSaving(s => { const n = {...s}; delete n[v.id]; return n; }); }
  }

  const theme = useMemo(() => themeQuartz.withParams({
    fontSize: 12, rowHeight: 36, headerHeight: 36,
    ...SX_GRID_PARAMS,
  }), []);

  const defaultColDef = useMemo(() => ({
    sortable: true, resizable: true, suppressMovable: false,
  }), []);

  const columnDefs = useMemo(() => {
    const isInput = vars.length > 0 && /input/i.test(vars[0].dir);
    const cols = [
      {
        headerName: 'Block', field: 'blockName',
        filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 120, flex: 1,
        cellStyle: { fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--color-text-secondary)' },
      },
      {
        headerName: 'Parameter', field: 'name',
        filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 140, flex: 1.2,
        cellStyle: { fontFamily: 'var(--font-mono)', fontWeight: 500 },
      },
      {
        headerName: 'Data Type', field: 'dtype',
        filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 100, flex: 0.8,
        cellStyle: { fontSize: 11, color: 'var(--color-text-secondary)' },
      },
      {
        headerName: 'Dir', field: 'dir',
        filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 70, flex: 0.6,
        cellRenderer: p => (
          <span style={{
            padding: '1px 5px', borderRadius: 4, fontSize: 10, fontWeight: 500,
            background: isInput ? 'var(--sx-petrol-bg)' : 'var(--sx-green-bg)',
            color: isInput ? 'var(--sx-petrol)' : 'var(--sx-green-strong)',
          }}>
            {p.value || '—'}
          </span>
        ),
      },
      {
        headerName: 'Default', field: 'val',
        filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 110, flex: 1,
        cellRenderer: p => {
          const v = p.data;
          const canEdit = editable && !!v.id;

          if (canEdit) {
            return (
              <input
                key={v.id}
                defaultValue={v.val || ''}
                onChange={e => { draftsRef.current[v.id] = e.target.value; }}
                onBlur={e => commitVal(v, e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.target.blur();
                  if (e.key === 'Escape') { e.target.value = v.val || ''; e.target.blur(); }
                }}
                title="Click to edit default value"
                style={{
                  width: '100%', padding: '2px 5px', fontSize: 11, fontFamily: 'var(--font-mono)',
                  border: '1px solid transparent',
                  borderRadius: '4px', background: 'transparent',
                  color: 'var(--color-text-primary)',
                  cursor: 'text', outline: 'none',
                }}
              />
            );
          }
          return <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--color-text-secondary)' }}>{v.val || '—'}</div>;
        },
      },
    ];

    if (showValid) {
      cols.push({
        headerName: '', colId: 'valid', sortable: false, filter: false, resizable: false,
        width: 70, maxWidth: 70,
        cellRenderer: p => {
          const v = p.data;
          const isVSaving = !!validSaving[v.id];
          const isInputVar = /input/i.test(v.dir);
          return (
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <button
                onClick={() => toggleValid(v)}
                disabled={isVSaving || !v.id}
                title={v.isValid ? 'Remove from wiring palette' : 'Mark as available for wiring'}
                style={{
                  border: 'none', background: 'transparent', cursor: v.id ? 'pointer' : 'default',
                  padding: '2px 4px', fontSize: 14, lineHeight: 1,
                  opacity: isVSaving ? 0.4 : 1,
                  color: v.isValid ? (isInputVar ? 'var(--sx-petrol)' : 'var(--sx-green-strong)') : 'var(--color-text-secondary)',
                }}
              >
                {v.isValid
                  ? <i className="ti ti-plug-connected" />
                  : <i className="ti ti-plug" />}
              </button>
            </div>
          );
        },
      });
    }

    cols.push({
      headerName: 'Comment', field: 'comment',
      filter: 'agTextColumnFilter', floatingFilter: true, minWidth: 160, flex: 1.5,
      cellStyle: { fontSize: 11, color: 'var(--color-text-secondary)' },
    });

    return cols;
  }, [validSaving, editable, showValid, vars]);

  const getRowId = useCallback(p => String(p.data.id || p.data.name), []);
  const getRowClass = useCallback(p => {
    return p.data.isValid ? 'ag-row-valid-for-wiring' : '';
  }, []);

  return (
    <div className="ig-root" style={{ width: '100%', height: '100%', overflowY: 'auto', background: 'var(--sx-surface)' }}>
      <AgGridReact
        ref={gridRef}
        theme={theme}
        domLayout="autoHeight"
        rowData={vars}
        columnDefs={columnDefs}
        defaultColDef={defaultColDef}
        getRowId={getRowId}
        getRowClass={getRowClass}
        animateRows={false}
      />
    </div>
  );
}

// ── Mode Commands sub-tab ─────────────────────────────────────────────────────
function ModeCommandsPanel({ valveCommands, onValveCommandsChange }) {
  // Local draft: array of { name, value }
  const [draft, setDraft]   = useState(null);  // null = not editing
  const [busy, setBusy]     = useState(false);
  const [err, setErr]       = useState("");

  function startEdit() {
    setDraft((valveCommands || []).map(c => ({ name: c.name, value: c.value })));
    setErr("");
  }
  function cancelEdit() { setDraft(null); setErr(""); }

  function addRow() {
    setDraft(d => [...d, { name: "", value: 0 }]);
  }
  function removeRow(i) {
    setDraft(d => d.filter((_, j) => j !== i));
  }
  function updateRow(i, field, rawVal) {
    setDraft(d => d.map((r, j) => j !== i ? r : {
        ...r,
        [field]: field === "value" ? (parseInt(rawVal) || 0) : rawVal,
    }));
  }

  async function handleSave() {
    setErr("");
    for (const r of draft) {
        if (!r.name.trim()) { setErr("All rows must have a name"); return; }
    }
    setBusy(true);
    try {
        await saveValveCommands(draft.map(r => ({ name: r.name.trim().toUpperCase(), value: r.value })));
        setDraft(null);
        if (onValveCommandsChange) await onValveCommandsChange();
    } catch (e) {
        setErr(e.message);
    } finally { setBusy(false); }
  }

  const inputSx = { padding: "3px 6px", border: "0.5px solid var(--color-border-secondary)",
    borderRadius: "var(--border-radius-md)", fontSize: 12, boxSizing: "border-box",
    background: "var(--color-background-primary)", color: "var(--color-text-primary)" };

  const rows = draft ?? (valveCommands || []).map(c => ({ name: c.name, value: c.value }));

  return (
    <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1rem" }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Mode Commands</div>
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 2 }}>
              Define the named command → integer value lookup used in matrix cell dropdowns.
            </div>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            {draft ? (
              <>
                <Btn onClick={addRow} style={{ fontSize: 11 }}><i className="ti ti-plus" /> Add row</Btn>
                <Btn onClick={handleSave} disabled={busy} style={{ fontSize: 11, background: "var(--color-primary)", color: "var(--sx-on-color)" }}>
                  {busy ? "Saving…" : "Save"}
                </Btn>
                <Btn onClick={cancelEdit} style={{ fontSize: 11 }}>Cancel</Btn>
              </>
            ) : (
              <Btn onClick={startEdit} style={{ fontSize: 11 }}><i className="ti ti-pencil" /> Edit</Btn>
            )}
          </div>
        </div>

        {err && <div style={{ color: "var(--sx-red)", fontSize: 12, marginBottom: 8 }}>{err}</div>}

        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%", maxWidth: 480 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                <th style={{ padding: "4px 8px", borderBottom: "0.5px solid var(--color-border-tertiary)", textAlign: "left", fontWeight: 600 }}>Command Name</th>
                <th style={{ padding: "4px 8px", borderBottom: "0.5px solid var(--color-border-tertiary)", textAlign: "center", fontWeight: 600, width: 90 }}>Value</th>
                {draft && <th style={{ width: 30 }} />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={{ borderBottom: "0.5px solid var(--color-border-tertiary)",
                    background: i % 2 === 0 ? "transparent" : "var(--color-background-secondary)" }}>
                  <td style={{ padding: "3px 8px" }}>
                    {draft ? (
                      <input value={r.name} onChange={e => updateRow(i, "name", e.target.value)}
                        placeholder="e.g. OPEN" style={{ ...inputSx, width: "100%", fontFamily: "var(--font-mono)" }} />
                    ) : (
                      <span style={{ fontFamily: "var(--font-sans)", fontSize: 12 }}>{r.name}</span>
                    )}
                  </td>
                  <td style={{ padding: "3px 8px", textAlign: "center" }}>
                    {draft ? (
                      <input type="number" value={r.value} onChange={e => updateRow(i, "value", e.target.value)}
                        style={{ ...inputSx, width: 80, textAlign: "center", fontFamily: "var(--font-mono)" }} />
                    ) : (
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{r.value}</span>
                    )}
                  </td>
                  {draft && (
                    <td style={{ padding: "3px 4px", textAlign: "center" }}>
                      <button onClick={() => removeRow(i)}
                        style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--sx-red)", fontSize: 13 }}>
                        <i className="ti ti-x" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={draft ? 3 : 2} style={{ padding: "1rem", textAlign: "center", fontSize: 12, color: "var(--color-text-secondary)" }}>
                    No commands defined — click Edit to add entries.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
    </div>
  );
}

// ── Composite CM Types sub-tab ────────────────────────────────────────────────
const EMPTY_COMPOSITE = { name: "", description: "", members: [], is_matrix: false, matrixColumns: [], matrixModes: [],
  seq_enabled: false, seq_allow_parallel: false, seq_gaps_error: false };
const EMPTY_MEMBER    = { cm_type_name: "", hierarchy_folder: "", name_prefix: "", name_suffix: "", scope: "unit", roles: {} };

function CompositeCmPanel({ cmtProfiles, ensureLoaded, onCompositesChange, valveCommands, projectId }) {
  const [composites, setComposites]   = useState([]);
  const [selectedId, setSelectedId]   = useState(null);
  const [editing, setEditing]         = useState(null);   // draft being edited
  // IEMT_SEQ array limits from the project's library block definitions (from GET detail)
  const [seqLimits, setSeqLimits]     = useState(null);
  const [busy, setBusy]               = useState(false);
  const [localErr, setLocalErr]       = useState("");
  // Cache of valid vars per cm type name: { [cmTypeName]: { inputs: [], outputs: [] } }
  const [validVarsCache, setValidVarsCache] = useState({});
  // Add-connection controls
  const [wire, setWire] = useState({ type: "interconnection", fromIdx: "", fromVar: "", toIdx: "", toVar: "", staticValue: "", valueMode: "static", column: "", prefix: "", suffix: "" });

  // IO Connection state — rules per member cm_type_name, keyed by cm_type_name
  // { [cmTypeName]: { cmType, rules, blocks, vars } }
  const [ioRulesCache, setIoRulesCache]   = useState({});
  // New-rule draft: paramKey encodes "block>>var" of the selected input parameter
  const [ioWire, setIoWire] = useState({ memberIdx: "", paramKey: "", suffix: "", prefix: "", required: true });
  const [ioErr, setIoErr]                 = useState("");
  // Child block editing: index of the IO rule being edited for child blocks
  const [editingIoRuleIdx, setEditingIoRuleIdx] = useState(null);

  // Load IO rules when child block editor modal opens (ensure blocks are fetched)
  useEffect(() => {
    if (editingIoRuleIdx !== null && editing?.members) {
      const memberIdx = editing.connections[editingIoRuleIdx]?.to_member_idx;
      if (memberIdx !== undefined && editing.members[memberIdx]) {
        loadIoRulesForMembers([editing.members[memberIdx]]);
      }
    }
  }, [editingIoRuleIdx, editing?.members, editing?.connections]);

  // Column-name suggestions for derived Value connections, sourced from the most
  // recently uploaded IO import across all projects (this panel has no single project
  // in scope). Column names are stored as free strings, so this only seeds the
  // dropdown — actual resolution always uses whichever import the target project has.
  const [ioColumns, setIoColumns] = useState([]);
  const [otherCompositeMembers, setOtherCompositeMembers] = useState([]);

  useEffect(() => {
    (async () => {
      try {
        const latest = await getLatestIoImport();
        if (latest?.id) {
          const { headers } = await getIOHeaders(latest.id);
          setIoColumns(headers || []);
        }
      } catch { setIoColumns([]); }
    })();
  }, []);

  // Load members from other composites for role assignment dropdowns
  useEffect(() => {
    const loadOtherMembers = async () => {
      const members = [];
      for (const comp of composites) {
        if (comp.id === selectedId) continue; // Skip current composite
        try {
          const detail = await getCompositeCmType(projectId, comp.id);
          for (const member of (detail.members || [])) {
            if (member.cm_type_name) {
              members.push({
                label: `${comp.name} — ${member.cm_type_name}`,
                value: `${comp.id}::${member.cm_type_name}`,
                compositeName: comp.name,
                compositeId: comp.id,
                memberType: member.cm_type_name,
              });
            }
          }
        } catch (e) {
          // Silently skip composites we can't load
        }
      }
      setOtherCompositeMembers(members);
    };
    loadOtherMembers();
  }, [composites, selectedId]);

  useEffect(() => { load(); }, []);

  // Sync valid vars cache from already-loaded profiles (e.g. user visited Library tab first)
  useEffect(() => {
    const updates = {};
    for (const p of cmtProfiles) {
        if (!p.subBlocks) continue;
        const allVars = p.subBlocks.flatMap(b => b.vars.map(v => ({ ...v, blockName: b.name })));
        updates[p.id] = {
          inputs:  allVars.filter(v => /input/i.test(v.dir) && v.isValid),
          outputs: allVars.filter(v => /output/i.test(v.dir) && v.isValid),
        };
    }
    if (Object.keys(updates).length) setValidVarsCache(prev => ({ ...prev, ...updates }));
  }, [cmtProfiles]);

  // Sliding-glider geometry for the composite list. Measured from the selected
  // row itself so a taller row (e.g. one wrapping the MTX badge) can't make the
  // highlight drift the way `index * rowHeight` would.
  const rowRef = useRef(null);
  const [glider, setGlider] = useState({ top: 0, height: 44 });
  const scrolledToSelRef = useRef(false);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    if (!scrolledToSelRef.current) {
      scrolledToSelRef.current = true;
      el.scrollIntoView({ block: "nearest" });
    }
    setGlider(prev =>
      prev.top === el.offsetTop && prev.height === el.offsetHeight
        ? prev
        : { top: el.offsetTop, height: el.offsetHeight });
  });

  // Restore the last selected composite (or the first) once the list arrives.
  const restoredSelRef = useRef(false);
  useEffect(() => {
    if (restoredSelRef.current || !composites.length) return;
    restoredSelRef.current = true;
    if (selectedId != null || editing) return;
    const saved = readLibSel(projectId, "composite");
    const match = composites.find(c => String(c.id) === saved) || composites[0];
    selectComposite(match.id);
  }, [composites]);

  useEffect(() => { if (selectedId != null) writeLibSel(projectId, "composite", selectedId); }, [selectedId, projectId]);

  async function load() {
    try { setComposites(await listCompositeCmTypes(projectId)); } catch (e) { setLocalErr(e.message); }
  }

  function startNew() {
    setSelectedId(null);
    setEditing({ ...EMPTY_COMPOSITE, members: [], connections: [], matrixColumns: [], matrixModes: [] });
    setSeqLimits(null);
    setWire({ type: "interconnection", fromIdx: "", fromVar: "", toIdx: "", toVar: "", staticValue: "", valueMode: "static", column: "", prefix: "", suffix: "" });
    setIoWire({ memberIdx: "", paramKey: "", suffix: "", prefix: "", required: true });
    setIoErr("");
    setLocalErr("");
  }

  async function ensureValidVars(cmTypeNames) {
    const missing = cmTypeNames.filter(n => n && !validVarsCache[n]);
    if (!missing.length) return;
    const results = await Promise.all(missing.map(n => ensureLoaded?.(n).catch(() => null)));
    const updates = {};
    missing.forEach((n, i) => {
        const profile = results[i];
        if (!profile?.subBlocks) return;
        const allVars = profile.subBlocks.flatMap(b => b.vars.map(v => ({ ...v, blockName: b.name })));
        updates[n] = {
          inputs:  allVars.filter(v => /input/i.test(v.dir) && v.isValid),
          outputs: allVars.filter(v => /output/i.test(v.dir) && v.isValid),
        };
    });
    if (Object.keys(updates).length) setValidVarsCache(prev => ({ ...prev, ...updates }));
  }

  // Roles live on the CM type, not on the composite member — but `roles` is only
  // attached to a profile once ensureLoaded() has fetched its detail. The list
  // from listCmTypes() has no roles, so an EM/EPH member renders "no roles" until
  // its type is loaded. ensureValidVars() can't be relied on for this: it
  // early-returns whenever validVarsCache is already warm.
  useEffect(() => {
    const pending = (editing?.members || [])
      .map(m => m.cm_type_name)
      .filter(n => n && !cmtProfiles.find(p => p.cmType === n)?.roles);
    if (!pending.length) return;
    Promise.all([...new Set(pending)].map(n => ensureLoaded?.(n).catch(() => null)));
  }, [editing?.members, cmtProfiles, ensureLoaded]);

  async function loadIoRulesForMembers(members) {
    const missing = members.filter(m => m.cm_type_name && !ioRulesCache[m.cm_type_name]);
    if (!missing.length) return;
    const results = await Promise.all(
        missing.map(m =>
          getIoConnections(
            projectId,
            // We need the lib_cm_types.id — look it up from cmtProfiles
            cmtProfiles.find(p => p.cmType === m.cm_type_name)?.id
          ).catch(() => null)
        )
    );
    const updates = {};
    missing.forEach((m, i) => {
        if (results[i]) updates[m.cm_type_name] = results[i];
    });
    if (Object.keys(updates).length) setIoRulesCache(prev => ({ ...prev, ...updates }));
  }

  async function selectComposite(id) {
    setSelectedId(id);
    setLocalErr("");
    setWire({ type: "interconnection", fromIdx: "", fromVar: "", toIdx: "", toVar: "", staticValue: "", valueMode: "static", column: "", prefix: "", suffix: "" });
    try {
        const detail = await getCompositeCmType(projectId, id);
        const members = detail.members || [];
        setEditing({
          name:          detail.name,
          description:   detail.description || "",
          members,
          connections:   detail.connections || [],
          is_matrix:     !!detail.is_matrix,
          matrixColumns: detail.matrixColumns || [],
          matrixModes:   (detail.matrixModes || []).map(m => ({
            mode_nr:   m.mode_nr,
            mode_name: m.mode_name,
            cells:     m.cells || {},
            steps:     m.steps || {},
          })),
          seq_enabled:        !!detail.seq_enabled,
          seq_allow_parallel: !!detail.seq_allow_parallel,
          seq_gaps_error:     !!detail.seq_gaps_error,
        });
        setSeqLimits(detail.seqLimits || null);
        await ensureValidVars(members.map(m => m.cm_type_name).filter(Boolean));
        await loadIoRulesForMembers(members);
    } catch (e) { setLocalErr(e.message); }
  }

  async function handleSave() {
    if (!editing?.name?.trim()) { setLocalErr("Name is required"); return; }
    if (!editing.members.length) { setLocalErr("Add at least one CM type member"); return; }
    const invalidMember = editing.members.find(m => !m.cm_type_name.trim());
    if (invalidMember) { setLocalErr("All members must have a CM type selected"); return; }
    if (editing.is_matrix) {
        if (!editing.matrixColumns?.length) { setLocalErr("Add at least one valve column"); return; }
        if (!editing.matrixModes?.length) { setLocalErr("Add at least one mode row"); return; }
        if (editing.seq_enabled) {
          const seqCheck = validateSequence(
            { columns: editing.matrixColumns, modes: editing.matrixModes },
            { allowParallel: !!editing.seq_allow_parallel, gapsAreErrors: !!editing.seq_gaps_error },
            seqLimits || {});
          if (seqCheck.errors.length) {
            setLocalErr(`Valve sequence: ${seqCheck.errors[0].message}${seqCheck.errors.length > 1 ? ` (+${seqCheck.errors.length - 1} more)` : ""}`);
            return;
          }
        }
    }

    setBusy(true);
    setLocalErr("");
    try {
        const payload = {
          name:          editing.name.trim(),
          description:   editing.description.trim(),
          is_matrix:     !!editing.is_matrix,
          members:       editing.members,
          connections:   editing.connections || [],
          matrixColumns: editing.is_matrix ? (editing.matrixColumns || []) : [],
          // Steps are edited as raw text; send validated integers only
          matrixModes:   editing.is_matrix ? (editing.matrixModes || []).map(m => ({
            ...m,
            steps: Object.fromEntries(Object.entries(m.steps || {})
              .map(([col, raw]) => [col, parseStep(raw)])
              .filter(([, p]) => p.ok && p.value !== 0)
              .map(([col, p]) => [col, p.value])),
          })) : [],
          seq_enabled:        !!editing.is_matrix && !!editing.seq_enabled,
          seq_allow_parallel: !!editing.seq_allow_parallel,
          seq_gaps_error:     !!editing.seq_gaps_error,
        };
        if (selectedId) {
          await updateCompositeCmType(projectId, selectedId, payload);
        } else {
          const r = await createCompositeCmType(projectId, payload);
          setSelectedId(r.id);
        }
        await load();
        onCompositesChange?.();
    } catch (e) { setLocalErr(e.message); }
    finally { setBusy(false); }
  }

  async function handleDelete(id) {
    const comp = composites.find(c => c.id === id);
    if (!window.confirm(`Delete composite "${comp?.name}"?`)) return;
    setBusy(true);
    try {
        await deleteCompositeCmType(projectId, id);
        if (selectedId === id) { setSelectedId(null); setEditing(null); }
        await load();
        onCompositesChange?.();
    } catch (e) { setLocalErr(e.message); }
    finally { setBusy(false); }
  }

  function addMember() {
    setEditing(prev => ({ ...prev, members: [...prev.members, { ...EMPTY_MEMBER }] }));
  }

  function updateMember(idx, key, value) {
    setEditing(prev => {
        const members = prev.members.map((m, i) => i === idx ? { ...m, [key]: value } : m);
        if (key === "cm_type_name" && value) {
          // Load valid vars and IO rules for the newly selected type
          ensureValidVars([value]);
          loadIoRulesForMembers([{ cm_type_name: value }]);
          // Drop connections that reference this member's old type variables
          const connections = (prev.connections || []).filter(c => c.from_member_idx !== idx && c.to_member_idx !== idx);
          return { ...prev, members, connections };
        }
        return { ...prev, members };
    });
  }

  function removeMember(idx) {
    setEditing(prev => ({
        ...prev,
        members: prev.members.filter((_, i) => i !== idx),
        connections: (prev.connections || []).filter(c => c.from_member_idx !== idx && c.to_member_idx !== idx),
    }));
  }

  function moveMember(idx, dir) {
    setEditing(prev => {
        const members = [...prev.members];
        const target = idx + dir;
        if (target < 0 || target >= members.length) return prev;
        [members[idx], members[target]] = [members[target], members[idx]];
        return { ...prev, members };
    });
  }

  function addConnection() {
    const { type, fromIdx, fromVar, toIdx, toVar, staticValue, valueMode, column, prefix, suffix } = wire;
    if (toIdx === "" || !toVar) return;
    if (type === "interconnection") {
        if (fromIdx === "" || !fromVar) return;
        const fi = parseInt(fromIdx), ti = parseInt(toIdx);
        if (fi === ti) { setLocalErr("Cannot connect a member to itself"); return; }
        const duplicate = (editing.connections || []).some(
          c => c.conn_type !== "value" && c.from_member_idx === fi && c.from_var_name === fromVar && c.to_member_idx === ti && c.to_var_name === toVar
        );
        if (duplicate) { setLocalErr("This connection already exists"); return; }
        setLocalErr("");
        setEditing(prev => ({
          ...prev,
          connections: [...(prev.connections || []), { conn_type: "interconnection", from_member_idx: fi, from_var_name: fromVar, to_member_idx: ti, to_var_name: toVar }],
        }));
        setWire(w => ({ ...w, fromVar: "", toVar: "" }));
    } else {
        // value type — static or derived
        const ti = parseInt(toIdx);
        const duplicate = (editing.connections || []).some(
          c => c.conn_type === "value" && c.to_member_idx === ti && c.to_var_name === toVar
        );
        if (duplicate) { setLocalErr("A value is already assigned to that input"); return; }

        if (valueMode === "derived") {
          if (!column) return;
          setLocalErr("");
          setEditing(prev => ({
            ...prev,
            connections: [...(prev.connections || []), {
              conn_type: "value", from_member_idx: -1, from_var_name: "",
              to_member_idx: ti, to_var_name: toVar,
              value_mode: "derived", column, prefix: prefix.trim(), suffix: suffix.trim(),
            }],
          }));
          setWire(w => ({ ...w, toVar: "", column: "", prefix: "", suffix: "" }));
        } else {
          if (!staticValue.trim()) return;
          setLocalErr("");
          setEditing(prev => ({
            ...prev,
            connections: [...(prev.connections || []), { conn_type: "value", from_member_idx: -1, from_var_name: "", to_member_idx: ti, to_var_name: toVar, value_mode: "static", static_value: staticValue.trim() }],
          }));
          setWire(w => ({ ...w, toVar: "", staticValue: "" }));
        }
    }
  }

  function removeConnection(i) {
    setEditing(prev => ({ ...prev, connections: prev.connections.filter((_, j) => j !== i) }));
  }

  const cmTypeOptions = cmtProfiles.map(p => p.cmType);

  return (
    <div>
        <div style={{ marginBottom: "1rem" }}>
          <div style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 4 }}>Composite CM Types</div>
          <div style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
            Group multiple CM types into a single reusable entity. Each member is placed in its own hierarchy folder and can carry a naming prefix/suffix.
          </div>
        </div>

        {localErr && (
          <div style={{ background: "var(--sx-red-bg)", border: "1px solid var(--sx-red-border)", borderRadius: "var(--border-radius-md)",
              padding: "8px 12px", marginBottom: "1rem", fontSize: 13, color: "var(--sx-red-strong)" }}>
            {localErr}
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 12, minHeight: "100vh" }}>
          {/* List panel */}
          <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-lg)",
              display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <div style={{ padding: "8px", borderBottom: "0.5px solid var(--color-border-tertiary)",
                background: "var(--color-background-secondary)", flexShrink: 0 }}>
              <Btn primary onClick={startNew} style={{ width: "100%", justifyContent: "center" }}>
                <i className="ti ti-plus" /> New Composite
              </Btn>
            </div>
            {/* Scroll lives on the outer div; the glass group inside is the
                positioning context, so the glider scrolls with the rows. */}
            <div style={{ overflowY: "auto", flex: 1, minHeight: 0 }}>
              {composites.length === 0 ? (
                <div style={{ padding: "1rem", fontSize: 12, color: "var(--color-text-secondary)", textAlign: "center" }}>
                  No composites yet
                </div>
              ) : (
                <div className="glass-radio-group-vertical">
                  {composites.some(c => c.id === selectedId) && (
                    <div className="glass-glider-vertical" style={{
                      height: glider.height,
                      transform: `translateY(${glider.top}px)`,
                    }} />
                  )}
                  {composites.map(c => (
                    <Fragment key={c.id}>
                      <input
                        type="radio"
                        id={`comp-${c.id}`}
                        name="composite-cm"
                        checked={selectedId === c.id}
                        onChange={() => selectComposite(c.id)} />
                      <label ref={selectedId === c.id ? rowRef : undefined}
                        htmlFor={`comp-${c.id}`}
                        style={{ justifyContent: "space-between" }}>
                        <div className="glass-label-text" title={c.name}>
                          <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                            <span style={{ fontSize: 12, fontWeight: 500, fontFamily: "var(--font-sans)", color: "inherit",
                                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
                            {!!c.is_matrix && (
                              <span style={{ fontSize: 9, padding: "0 4px", borderRadius: 3,
                                  background: "inherit", color: "inherit", fontWeight: 700, flexShrink: 0,
                                  border: "1px solid currentColor", opacity: 0.7 }}>MTX</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: "currentColor", marginTop: 2, opacity: 0.7,
                              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {c.is_matrix ? "Matrix CM" : `${c.member_count} member${c.member_count !== 1 ? "s" : ""}`}
                          </div>
                        </div>
                        {selectedId === c.id && (
                          <span onClick={e => { e.preventDefault(); e.stopPropagation(); handleDelete(c.id); }}
                            className="io-import-icon-delete" title="Delete composite"
                            style={{ cursor: "pointer", padding: "2px 4px",
                              color: "var(--sx-text-secondary)", fontSize: 13, lineHeight: 1, flexShrink: 0,
                              transition: "color 0.15s ease" }}>
                            <i className="ti ti-trash" />
                          </span>
                        )}
                      </label>
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Editor panel */}
          <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-lg)",
              padding: "1rem 1.25rem", overflowY: "auto", flex: 1 }}>
            {!editing ? (
              <div style={{ color: "var(--color-text-secondary)", fontSize: 13, paddingTop: "2rem", textAlign: "center" }}>
                Select a composite or create a new one
              </div>
            ) : (
              <>
                {/* Header fields */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: "1.25rem" }}>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
                        color: "var(--color-text-secondary)", display: "block", marginBottom: 4 }}>Name *</label>
                    <input value={editing.name} onChange={e => setEditing(p => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Composite_CM_AO"
                      style={{ width: "100%", padding: "6px 10px", border: "0.5px solid var(--color-border-secondary)",
                        borderRadius: "var(--border-radius-md)", fontSize: 13, boxSizing: "border-box",
                        background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                        fontFamily: "var(--font-mono)" }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
                        color: "var(--color-text-secondary)", display: "block", marginBottom: 4 }}>Description</label>
                    <input value={editing.description} onChange={e => setEditing(p => ({ ...p, description: e.target.value }))}
                      placeholder="Optional description"
                      style={{ width: "100%", padding: "6px 10px", border: "0.5px solid var(--color-border-secondary)",
                        borderRadius: "var(--border-radius-md)", fontSize: 13, boxSizing: "border-box",
                        background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
                  </div>
                </div>

                {/* Members table */}
                <div style={{ marginBottom: "1rem" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <SLabel text="Members" />
                    <Btn onClick={addMember} style={{ fontSize: 11 }}>
                      <i className="ti ti-plus" /> Add member
                    </Btn>
                  </div>

                  {editing.members.length === 0 ? (
                    <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
                        padding: "1.5rem", textAlign: "center", fontSize: 13, color: "var(--color-text-secondary)" }}>
                      No members — click "Add member" to start
                    </div>
                  ) : (
                    <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)", overflow: "hidden" }}>
                      {/* Table header */}
                      <div style={{ display: "grid",
                          gridTemplateColumns: "28px 1fr 110px 95px 95px 96px 56px",
                          padding: "5px 8px", background: "var(--color-background-secondary)",
                          borderBottom: "0.5px solid var(--color-border-tertiary)", gap: 6 }}>
                        {["", "CM Type", "Folder", "Prefix", "Suffix", "Scope", ""].map((h, i) => (
                          <div key={i} style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                              letterSpacing: "0.04em", color: "var(--color-text-secondary)" }}>{h}</div>
                        ))}
                      </div>

                      {editing.members.map((m, idx) => (
                        <div key={idx} style={{ display: "grid",
                            gridTemplateColumns: "28px 1fr 110px 95px 95px 96px 56px",
                            padding: "6px 8px", gap: 6, alignItems: "center",
                            borderBottom: idx < editing.members.length - 1 ? "0.5px solid var(--color-border-tertiary)" : "none",
                            background: idx % 2 === 0 ? "transparent" : "var(--color-background-secondary)" }}>

                          {/* Reorder */}
                          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                            <button onClick={() => moveMember(idx, -1)} disabled={idx === 0}
                              style={{ border: "none", background: "transparent", cursor: idx === 0 ? "default" : "pointer",
                                color: "var(--color-text-secondary)", fontSize: 11, padding: "1px 2px", lineHeight: 1, opacity: idx === 0 ? 0.3 : 1 }}>
                              <i className="ti ti-chevron-up" />
                            </button>
                            <button onClick={() => moveMember(idx, 1)} disabled={idx === editing.members.length - 1}
                              style={{ border: "none", background: "transparent",
                                cursor: idx === editing.members.length - 1 ? "default" : "pointer",
                                color: "var(--color-text-secondary)", fontSize: 11, padding: "1px 2px", lineHeight: 1,
                                opacity: idx === editing.members.length - 1 ? 0.3 : 1 }}>
                              <i className="ti ti-chevron-down" />
                            </button>
                          </div>

                          {/* CM Type */}
                          <select value={m.cm_type_name} onChange={e => updateMember(idx, "cm_type_name", e.target.value)}
                            style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                              borderRadius: "var(--border-radius-md)", fontSize: 12,
                              background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                              fontFamily: "var(--font-mono)" }}>
                            <option value="">— select —</option>
                            {cmTypeOptions.map(t => <option key={t} value={t}>{t}</option>)}
                          </select>

                          {/* Hierarchy Folder */}
                          <input value={m.hierarchy_folder} onChange={e => updateMember(idx, "hierarchy_folder", e.target.value)}
                            placeholder="CM"
                            style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                              borderRadius: "var(--border-radius-md)", fontSize: 12, boxSizing: "border-box",
                              background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />

                          {/* Prefix */}
                          <input value={m.name_prefix} onChange={e => updateMember(idx, "name_prefix", e.target.value)}
                            placeholder="e.g. NIF_"
                            style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                              borderRadius: "var(--border-radius-md)", fontSize: 12, boxSizing: "border-box",
                              background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                              fontFamily: "var(--font-mono)" }} />

                          {/* Suffix */}
                          <input value={m.name_suffix} onChange={e => updateMember(idx, "name_suffix", e.target.value)}
                            placeholder="e.g. _1"
                            style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                              borderRadius: "var(--border-radius-md)", fontSize: 12, boxSizing: "border-box",
                              background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                              fontFamily: "var(--font-mono)" }} />

                          {/* Scope — unit (per unit) vs project (one shared instance) */}
                          <select value={m.scope || "unit"} onChange={e => updateMember(idx, "scope", e.target.value)}
                            title="Unit: one instance per unit. Project: a single shared instance per User Project."
                            style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                              borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                              background: m.scope === "project" ? "var(--sx-yellow-bg)" : "var(--color-background-primary)",
                              color: "var(--color-text-primary)" }}>
                            <option value="unit">Unit</option>
                            <option value="project">Project</option>
                          </select>

                          {/* Remove */}
                          <button onClick={() => removeMember(idx)}
                            style={{ border: "none", background: "transparent", cursor: "pointer",
                              color: "var(--sx-red)", fontSize: 14, padding: "2px 4px" }}>
                            <i className="ti ti-x" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Naming preview */}
                  {editing.members.length > 0 && editing.members.some(m => m.cm_type_name) && (
                    <div style={{ marginTop: 10, padding: "8px 12px",
                        background: "var(--color-background-secondary)", borderRadius: "var(--border-radius-md)",
                        border: "0.5px solid var(--color-border-tertiary)" }}>
                      <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
                          color: "var(--color-text-secondary)", marginBottom: 6 }}>
                        Naming preview (base name = "TAG")
                      </div>
                      {editing.members.filter(m => m.cm_type_name).map((m, i) => {
                        const derivedName = `${m.name_prefix || ""}TAG${m.name_suffix || ""}`;
                        return (
                          <div key={i} style={{ display: "flex", gap: 10, alignItems: "center",
                              fontSize: 12, marginBottom: 3, fontFamily: "var(--font-mono)" }}>
                            <span style={{ color: "var(--color-text-secondary)", minWidth: 130, overflow: "hidden",
                                textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.cm_type_name}</span>
                            <span style={{ color: "var(--color-text-secondary)" }}>→</span>
                            <span style={{ fontWeight: 500 }}>{derivedName}</span>
                            <span style={{ color: "var(--color-text-secondary)", fontSize: 11 }}>
                              in <em>{m.hierarchy_folder || "(unit root — no subfolder)"}</em>
                              {m.scope === "project" && <span style={{ marginLeft: 6, padding: "1px 5px", borderRadius: 4,
                                  background: "var(--sx-yellow-bg)", color: "var(--sx-orange-strong)", fontSize: 10, fontWeight: 600,
                                  fontFamily: "var(--font-sans)" }}>project · shared</span>}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Role assignment for EM/EPH members */}
                  {editing.members.length > 0 && editing.members.map((m, idx) => {
                    const cmProfile = cmtProfiles.find(p => p.cmType === m.cm_type_name);
                    const libType = cmProfile?.libType || '';
                    const isEMorEPH = libType === 'EquipmentModule' || libType === 'EquipmentPhase';
                    if (!isEMorEPH || !cmProfile) return null;

                    const roles = cmProfile.roles;
                    const roleKindMap = cmProfile.roleKindMap || {};
                    const memberRoles = m.roles || {};
                    const availableMembers = otherCompositeMembers;

                    return (
                      <div key={`roles-${idx}`} style={{ marginTop: "1.5rem", padding: "12px",
                          background: "var(--color-background-secondary)", borderRadius: "var(--border-radius-md)",
                          border: "0.5px solid var(--color-border-tertiary)" }}>
                        <div style={{ marginBottom: 10 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
                              color: "var(--color-text-secondary)" }}>
                            Roles: {m.cm_type_name}
                            <span style={{ marginLeft: 6, fontSize: 9, padding: "1px 5px", borderRadius: 4,
                                background: "var(--sx-petrol-bg)", color: "var(--sx-petrol-strong)", fontFamily: "var(--font-mono)" }}>
                              {libType === "EquipmentPhase" ? "EPH" : "EM"}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginTop: 2 }}>
                            Assign roles to members
                          </div>
                        </div>

                        {roles == null ? (
                          <div style={{ fontSize: 12, color: "var(--color-text-secondary)", fontStyle: "italic", padding: "8px" }}>
                            Loading roles…
                          </div>
                        ) : roles.length === 0 ? (
                          <div style={{ fontSize: 12, color: "var(--color-text-secondary)", fontStyle: "italic", padding: "8px" }}>
                            No roles defined in library for this type.
                          </div>
                        ) : (
                          <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)",
                              overflow: "hidden" }}>
                            {roles.map((role, roleIdx) => {
                              const roleKind = roleKindMap[role] || "cm";
                              const assignment = memberRoles[role] || { alias: "", member: "", projectScope: false };
                              return (
                                <div key={role} style={{ display: "grid", gridTemplateColumns: "120px 1fr 1fr 92px",
                                    gap: 8, padding: "10px 12px", alignItems: "center",
                                    borderBottom: roleIdx < roles.length - 1
                                      ? "0.5px solid var(--color-border-tertiary)" : "none",
                                    background: roleIdx % 2 === 0 ? "var(--color-background-primary)" : "var(--color-background-secondary)" }}>

                                  {/* Role label with badge */}
                                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500, fontSize: 12, color: "var(--color-text-primary)" }}>
                                      {role}
                                    </span>
                                    <span style={{ fontSize: 9, padding: "0 4px", borderRadius: 4,
                                        background: roleKind === "em" ? "var(--sx-petrol-bg)" : "var(--color-background-secondary)",
                                        color: roleKind === "em" ? "var(--sx-petrol-strong)" : "var(--color-text-secondary)" }}>
                                      {roleKind === "em" ? "EM" : "CM"}
                                    </span>
                                  </div>

                                  {/* Alias input */}
                                  <input value={assignment.alias || ""}
                                    onChange={e => {
                                      setEditing(prev => ({
                                        ...prev,
                                        members: prev.members.map((mem, i) => i === idx
                                          ? { ...mem, roles: { ...memberRoles, [role]: { ...assignment, alias: e.target.value } } }
                                          : mem),
                                      }));
                                    }}
                                    placeholder="e.g. equipment_phase_a"
                                    style={{ padding: "5px 8px", border: "0.5px solid var(--color-border-secondary)",
                                      borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                                      background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />

                                  {/* Member dropdown — shows members from other composites */}
                                  <select value={assignment.member || ""}
                                    onChange={e => {
                                      setEditing(prev => ({
                                        ...prev,
                                        members: prev.members.map((mem, i) => i === idx
                                          ? { ...mem, roles: { ...memberRoles, [role]: { ...assignment, member: e.target.value } } }
                                          : mem),
                                      }));
                                    }}
                                    title={availableMembers.length === 0 ? "Loading members from other composites..." : "Select a member from another composite"}
                                    style={{ padding: "5px 8px", border: "0.5px solid var(--color-border-secondary)",
                                      borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                                      background: "var(--color-background-primary)", color: "var(--color-text-primary)", cursor: "pointer" }}>
                                    <option value="">— select member —</option>
                                    {availableMembers.map((opt, optIdx) => (
                                      <option key={optIdx} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>

                                  {/* Project scope — target is a fixed instance name
                                      (memberPrefix + alias), not "<unit>_<alias>".
                                      Use for roles pointing at a project-scope
                                      (singleton) member instead of a per-unit one. */}
                                  <label title="Target is a project-scope (singleton) instance — resolved as the member's prefix + alias, with no unit name."
                                    style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10,
                                      color: "var(--color-text-secondary)", cursor: "pointer", whiteSpace: "nowrap" }}>
                                    <input type="checkbox" checked={!!assignment.projectScope}
                                      onChange={e => {
                                        setEditing(prev => ({
                                          ...prev,
                                          members: prev.members.map((mem, i) => i === idx
                                            ? { ...mem, roles: { ...memberRoles, [role]: { ...assignment, projectScope: e.target.checked } } }
                                            : mem),
                                        }));
                                      }} />
                                    Project
                                  </label>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Matrix toggle — shown after members are defined */}
                <div style={{ marginBottom: "1rem", display: "flex", alignItems: "center", gap: 10,
                    padding: "8px 12px", background: editing.is_matrix ? "var(--sx-surface-2)" : "var(--color-background-secondary)",
                    borderRadius: "var(--border-radius-md)", border: `0.5px solid ${editing.is_matrix ? "var(--sx-green-border)" : "var(--color-border-tertiary)"}` }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13 }}>
                    <input type="checkbox" checked={!!editing.is_matrix}
                      onChange={e => setEditing(p => ({ ...p, is_matrix: e.target.checked }))} />
                    <span style={{ fontWeight: 600 }}>Matrix CM</span>
                  </label>
                  <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
                    {editing.is_matrix
                      ? "Matrix grid is active — configure modes and valve states below"
                      : "Enable to configure an IEMT_MTX mode × valve state grid for this composite"}
                  </span>
                </div>

                {/* ── Matrix editor ─────────────────────────────────────────── */}
                {editing.is_matrix && (() => {
                  const columns    = editing.matrixColumns || [];
                  const modes      = editing.matrixModes   || [];
                  const cellSx     = { padding: "2px 4px", border: "0.5px solid var(--color-border-secondary)",
                    borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                    background: "var(--color-background-primary)", color: "var(--color-text-primary)", width: "100%" };

                  function addColumn() {
                    setEditing(p => ({ ...p, matrixColumns: [...(p.matrixColumns || []), ""] }));
                  }
                  function updateColumn(ci, val) {
                    setEditing(p => {
                      const matrixColumns = [...(p.matrixColumns || [])];
                      const oldName = matrixColumns[ci];
                      matrixColumns[ci] = val;
                      const matrixModes = (p.matrixModes || []).map(m => {
                        const cells = { ...m.cells };
                        if (oldName && cells[oldName] !== undefined) {
                          cells[val] = cells[oldName];
                          delete cells[oldName];
                        }
                        // Valve sequence steps follow the valve's name too
                        const steps = { ...(m.steps || {}) };
                        if (oldName && steps[oldName] !== undefined) {
                          steps[val] = steps[oldName];
                          delete steps[oldName];
                        }
                        return { ...m, cells, steps };
                      });
                      return { ...p, matrixColumns, matrixModes };
                    });
                  }
                  function removeColumn(ci) {
                    setEditing(p => {
                      const colName = (p.matrixColumns || [])[ci];
                      const matrixColumns = (p.matrixColumns || []).filter((_, i) => i !== ci);
                      const matrixModes = (p.matrixModes || []).map(m => {
                        const cells = { ...m.cells };
                        delete cells[colName];
                        const steps = { ...(m.steps || {}) };
                        delete steps[colName];
                        return { ...m, cells, steps };
                      });
                      return { ...p, matrixColumns, matrixModes };
                    });
                  }
                  function addMode() {
                    setEditing(p => {
                      const modes = p.matrixModes || [];
                      const maxNr = modes.reduce((mx, m) => Math.max(mx, m.mode_nr ?? 0), 0);
                      return { ...p, matrixModes: [...modes, { mode_nr: maxNr + 1, mode_name: "", cells: {} }] };
                    });
                  }
                  function removeMode(mi) {
                    setEditing(p => ({ ...p, matrixModes: (p.matrixModes || []).filter((_, i) => i !== mi) }));
                  }
                  function updateModeField(mi, key, val) {
                    setEditing(p => ({
                      ...p,
                      matrixModes: (p.matrixModes || []).map((m, i) =>
                        i === mi ? { ...m, [key]: key === "mode_nr" ? (parseInt(val) || 0) : val } : m
                      ),
                    }));
                  }
                  function setCell(mi, colName, rawVal) {
                    const intVal = parseInt(rawVal);
                    setEditing(p => ({
                      ...p,
                      matrixModes: (p.matrixModes || []).map((m, i) =>
                        i === mi ? { ...m, cells: { ...m.cells, [colName]: isNaN(intVal) ? 0 : intVal } } : m
                      ),
                    }));
                  }

                  // Shared styles for the header row background
                  const hdrBg = "var(--color-background-secondary)";
                  const borderH = "0.5px solid var(--color-border-tertiary)";

                  function exportCsv() {
                    const csv = buildMatrixCsv(columns, modes, (m, colName) => (m.cells || {})[colName] ?? 0);
                    downloadCsv(csv, `${editing.name || "matrix"}.csv`);
                  }

                  async function importCsv(file) {
                    const parsed = parseMatrixCsv(await readFileText(file));
                    if (!parsed) return;
                    const newModes = parsed.modes.map(m => ({ ...m, cells: {} }));
                    const newColumns = [];
                    for (const row of parsed.rows) {
                      newColumns.push(row.name);
                      newModes.forEach((m, mi) => {
                        const v = parseInt(row.values[mi]);
                        m.cells[row.name] = isNaN(v) ? 0 : v;
                      });
                    }
                    // Keep existing sequence steps for modes / valves that survive the import
                    setEditing(p => {
                      const oldSteps = new Map((p.matrixModes || []).map(m => [m.mode_nr, m.steps || {}]));
                      return {
                        ...p,
                        matrixColumns: newColumns,
                        matrixModes: newModes.map(m => ({
                          ...m,
                          steps: Object.fromEntries(Object.entries(oldSteps.get(m.mode_nr) || {})
                            .filter(([col]) => newColumns.includes(col))),
                        })),
                      };
                    });
                  }

                  return (
                    <div style={{ marginBottom: "1.25rem" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
                        <SLabel text="Mode × CM Matrix" />
                        <div style={{ display: "flex", gap: 6 }}>
                          <Btn onClick={exportCsv} style={{ fontSize: 11 }}
                            title="Export matrix to CSV (open in Excel, edit, then re-import)">
                            <i className="ti ti-download" /> Export CSV
                          </Btn>
                          <label style={{ display: "inline-flex", alignItems: "center", gap: 4,
                              cursor: "pointer", fontSize: 11,
                              padding: "4px 10px", borderRadius: "var(--border-radius-md)",
                              border: "0.5px solid var(--color-border-secondary)",
                              background: "var(--color-background-primary)",
                              color: "var(--color-text-primary)", userSelect: "none" }}
                            title="Import a previously exported CSV (replaces current matrix)">
                            <i className="ti ti-upload" /> Import CSV
                            <input type="file" accept=".csv" style={{ display: "none" }}
                              onChange={e => { const f = e.target.files[0]; if (f) { importCsv(f); e.target.value = ""; } }} />
                          </label>
                        </div>
                      </div>

                      {columns.length === 0 && modes.length === 0 ? (
                        <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
                            padding: "1rem", textAlign: "center", fontSize: 12, color: "var(--color-text-secondary)", marginTop: 8 }}>
                          No CMs or modes yet — use the buttons inside the table to start
                        </div>
                      ) : null}

                      <div style={{ overflowX: "auto", marginTop: 8 }}>
                        <table style={{ borderCollapse: "collapse", fontSize: 11 }}>
                          <thead>
                            <tr style={{ background: hdrBg }}>

                              {/* ── Corner cell: diagonal split "Mode / CM" ── */}
                              <th style={{ position: "relative", width: 110, minWidth: 110,
                                  padding: 0, borderBottom: borderH, borderRight: borderH,
                                  background: hdrBg }}>
                                <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
                                    pointerEvents: "none" }} preserveAspectRatio="none">
                                  <line x1="0" y1="0" x2="100%" y2="100%"
                                    stroke="var(--color-border-tertiary)" strokeWidth="1" />
                                </svg>
                                {/* "Mode" in upper-right — describes the column axis */}
                                <span style={{ position: "absolute", top: 5, right: 7,
                                    fontSize: 10, fontWeight: 600, color: "var(--color-text-secondary)",
                                    lineHeight: 1, userSelect: "none" }}>
                                  Mode
                                </span>
                                {/* "CM" in lower-left — describes the row axis */}
                                <span style={{ position: "absolute", bottom: 5, left: 7,
                                    fontSize: 10, fontWeight: 600, color: "var(--color-text-secondary)",
                                    lineHeight: 1, userSelect: "none" }}>
                                  CM
                                </span>
                                {/* Invisible spacer so the th has height */}
                                <div style={{ visibility: "hidden", padding: "14px 8px", fontSize: 10 }}>CM{"\n"}Mode</div>
                              </th>

                              {/* ── One <th> per mode: Nr input + Name input + X ── */}
                              {modes.map((mode, mi) => (
                                <th key={mi} style={{ padding: "5px 6px", borderBottom: borderH,
                                    borderRight: borderH, textAlign: "center", minWidth: 140,
                                    verticalAlign: "bottom", background: hdrBg }}>
                                  <div style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "stretch" }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                                      <input type="number" value={mode.mode_nr ?? mi + 1} min={1}
                                        onChange={e => updateModeField(mi, "mode_nr", e.target.value)}
                                        style={{ ...cellSx, width: 42, textAlign: "center",
                                          fontFamily: "var(--font-mono)", fontWeight: 600 }} />
                                      {/* X: delete this mode column */}
                                      <button onClick={() => removeMode(mi)}
                                        style={{ border: "none", background: "transparent", cursor: "pointer",
                                          color: "var(--sx-red)", fontSize: 13, padding: "0 2px", marginLeft: "auto" }}>
                                        <i className="ti ti-x" />
                                      </button>
                                    </div>
                                    <input value={mode.mode_name ?? ""} placeholder="e.g. Auto"
                                      onChange={e => updateModeField(mi, "mode_name", e.target.value)}
                                      style={{ ...cellSx, width: "100%" }} />
                                  </div>
                                </th>
                              ))}

                              {/* ── "+ Add mode" as the last header cell ── */}
                              <th style={{ padding: "6px 8px", borderBottom: borderH,
                                  verticalAlign: "middle", background: hdrBg, whiteSpace: "nowrap" }}>
                                <Btn onClick={addMode} style={{ fontSize: 11 }}>
                                  <i className="ti ti-plus" /> Add mode
                                </Btn>
                              </th>
                            </tr>
                          </thead>

                          <tbody>
                            {/* ── One row per CM ── */}
                            {columns.map((colName, ci) => (
                              <tr key={ci} style={{ borderBottom: borderH,
                                  background: ci % 2 === 0 ? "transparent" : hdrBg }}>

                                {/* X then editable CM name — delete is at the START for easy scanning */}
                                <td style={{ padding: "3px 6px", borderRight: borderH, whiteSpace: "nowrap" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                    <button onClick={() => removeColumn(ci)}
                                      style={{ border: "none", background: "transparent", cursor: "pointer",
                                        color: "var(--sx-red)", fontSize: 13, padding: "0 2px", flexShrink: 0 }}>
                                      <i className="ti ti-x" />
                                    </button>
                                    <input value={colName} onChange={e => updateColumn(ci, e.target.value)}
                                      placeholder={`RCM${String(ci + 1).padStart(2, "0")}`}
                                      style={{ ...cellSx, width: 90, fontFamily: "var(--font-mono)", fontWeight: 600 }} />
                                  </div>
                                </td>

                                {/* ── One dropdown cell per mode ── */}
                                {modes.map((mode, mi) => {
                                  const currentVal = (mode.cells || {})[colName] ?? 0;
                                  const knownOption = valveCommands.find(o => o.value === currentVal);
                                  return (
                                    <td key={mi} style={{ padding: "3px 6px", borderRight: borderH }}>
                                      <select
                                        value={knownOption ? currentVal : "__other__"}
                                        onChange={e => {
                                          if (e.target.value !== "__other__") setCell(mi, colName, e.target.value);
                                        }}
                                        style={{ ...cellSx, marginBottom: knownOption ? 0 : 3 }}>
                                        {valveCommands.map(o => (
                                          <option key={o.value} value={o.value}>{o.label}</option>
                                        ))}
                                        <option value="__other__">Other…</option>
                                      </select>
                                      {!knownOption && (
                                        <input type="number" value={currentVal} min={0}
                                          onChange={e => setCell(mi, colName, e.target.value)}
                                          placeholder="code"
                                          style={{ ...cellSx, fontFamily: "var(--font-mono)", marginTop: 2 }} />
                                      )}
                                    </td>
                                  );
                                })}

                                {/* Empty cell under "+ Add mode" column */}
                                <td />
                              </tr>
                            ))}

                            {/* ── "+ Add CM" as the last body row, in the label column ── */}
                            <tr>
                              <td style={{ padding: "5px 6px", borderRight: borderH }} colSpan={1}>
                                <Btn onClick={addColumn} style={{ fontSize: 11 }}>
                                  <i className="ti ti-plus" /> Add CM
                                </Btn>
                              </td>
                              {/* Span remaining mode cells + the add-mode column */}
                              <td colSpan={modes.length + 1} />
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()}

                {/* ── Valve sequence (IEMT_SEQ, optional) ───────────────────── */}
                {editing.is_matrix && (
                  <ValveSequenceEditor editing={editing} setEditing={setEditing}
                    limits={seqLimits} Btn={Btn} SLabel={SLabel} />
                )}

                {/* ── Connections (Interconnection + Value + IO) ────────────── */}
                {!editing.is_matrix && editing.members.length >= 1 && (() => {
                  const namedMembers = editing.members.filter(m => m.cm_type_name);
                  if (namedMembers.length < 1) return null;

                  const memberVars  = editing.members.map(m => validVarsCache[m.cm_type_name] || { inputs: [], outputs: [] });
                  const hasAnyValid = memberVars.some(mv => mv.inputs.length || mv.outputs.length);

                  const isInterconn = wire.type === "interconnection";
                  const isValue     = wire.type === "value";
                  const isIo        = wire.type === "io";

                  const fromMember  = isInterconn && wire.fromIdx !== "" ? editing.members[parseInt(wire.fromIdx)] : null;
                  const fromOutputs = fromMember ? (validVarsCache[fromMember.cm_type_name]?.outputs || []) : [];
                  const toMember    = wire.toIdx !== "" ? editing.members[parseInt(wire.toIdx)] : null;
                  const toInputs    = toMember ? (validVarsCache[toMember.cm_type_name]?.inputs || []) : [];

                  const conns = editing.connections || [];

                  // ── IO connection rules (persisted per lib_cm_type via API) ──
                  const ioRules = editing.members.flatMap((m, mIdx) => {
                    if (!m.cm_type_name) return [];
                    const cache = ioRulesCache[m.cm_type_name];
                    if (!cache) return [];
                    return (cache.rules || []).map(r => ({ ...r, memberIdx: mIdx, member: m }));
                  });

                  // Input and output parameters for the selected member (block is derived from the parameter)
                  // Only show valid parameters (is_valid = 1)
                  function ioParamsForMember(cmTypeName) {
                    const cache = ioRulesCache[cmTypeName];
                    if (!cache) return [];
                    return (cache.vars || []).filter(v => v.is_valid);
                  }
                  const ioMember   = ioWire.memberIdx !== "" ? editing.members[parseInt(ioWire.memberIdx)] : null;
                  const ioParams   = ioMember ? ioParamsForMember(ioMember.cm_type_name) : [];
                  const ioSelParam = ioWire.paramKey
                    ? ioParams.find(v => `${v.block_name}>>${v.name}` === ioWire.paramKey)
                    : null;
                  const ioDtype    = ioSelParam?.dtype || "";

                  const canAddIo = ioWire.memberIdx !== "" && !!ioSelParam;

                  function handleAddIoRule() {
                    if (!canAddIo) return;
                    setIoErr("");
                    // Add to connections array like Interconnection/Value
                    setEditing(prev => ({
                      ...prev,
                      connections: [...(prev.connections || []), {
                        conn_type: 'io_connection',
                        to_member_idx: parseInt(ioWire.memberIdx),
                        to_var_name: ioSelParam.name,        // parameter name (pin)
                        block_name: ioSelParam.block_name,   // block name (derived from param)
                        prefix: ioWire.prefix,
                        suffix: ioWire.suffix,
                        dtype: ioDtype,                      // data type (derived from param)
                        required: ioWire.required,
                        childBlocks: [],                     // NEW: cascade child blocks
                      }],
                    }));
                    setIoWire(w => ({ ...w, paramKey: "", suffix: "", prefix: "" }));
                  }

                  function handleDeleteIoRule(index) {
                    setEditing(prev => ({
                      ...prev,
                      connections: (prev.connections || []).filter((_, i) => i !== index),
                    }));
                  }

                  const isDerived = isValue && wire.valueMode === "derived";

                  const canAdd = isInterconn
                    ? wire.fromIdx !== "" && !!wire.fromVar && wire.toIdx !== "" && !!wire.toVar
                    : isValue
                      ? (isDerived
                          ? wire.toIdx !== "" && !!wire.toVar && !!wire.column
                          : wire.toIdx !== "" && !!wire.toVar && !!wire.staticValue.trim())
                      : false;

                  // Badge helpers
                  const TagOUT = () => (
                    <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 10, fontWeight: 700,
                        background: "var(--sx-green-bg)", color: "var(--sx-green-strong)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>OUT</span>
                  );
                  const TagIN = () => (
                    <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 10, fontWeight: 700,
                        background: "var(--sx-petrol-bg)", color: "var(--sx-petrol)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>IN</span>
                  );
                  const TagVAL = () => (
                    <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 10, fontWeight: 700,
                        background: "var(--sx-yellow-bg)", color: "var(--sx-orange-strong)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>VAL</span>
                  );
                  const TagIO = () => (
                    <span style={{ padding: "1px 6px", borderRadius: 4, fontSize: 10, fontWeight: 700,
                        background: "var(--sx-petrol-bg)", color: "var(--sx-petrol-strong)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>IO</span>
                  );

                  const selStyle = (borderColor) => ({
                    width: "100%", padding: "5px 6px", border: `0.5px solid ${borderColor}`,
                    borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                    background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                    fontFamily: "var(--font-mono)",
                  });

                  const hasAnyConn = conns.length > 0 || ioRules.length > 0;

                  return (
                    <div style={{ marginTop: "1.5rem" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                        <SLabel text="Connections" />
                        {!hasAnyValid && !isIo && (
                          <span style={{ fontSize: 11, color: "var(--sx-orange-strong)", background: "var(--sx-yellow-bg)",
                              padding: "2px 8px", borderRadius: 4, border: "0.5px solid var(--sx-yellow-border)" }}>
                            Mark input/output variables as "Valid" in Type Configuration first
                          </span>
                        )}
                      </div>

                      {ioErr && (
                        <div style={{ background: "var(--sx-red-bg)", border: "1px solid var(--sx-red-border)", borderRadius: "var(--border-radius-md)",
                            padding: "5px 10px", marginBottom: 8, fontSize: 12, color: "var(--sx-red-strong)" }}>
                          {ioErr}
                        </div>
                      )}

                      {/* Existing connections list (grouped by type) */}
                      {hasAnyConn && (
                        <div style={{ marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                          {(() => {
                            const ioConns = conns.filter(c => c.conn_type === 'io_connection');
                            const valueConns = conns.filter(c => c.conn_type === 'value');
                            const interconns = conns.filter(c => c.conn_type === 'interconnection');

                            const groups = [];
                            if (ioConns.length > 0) groups.push({ label: 'IO Connections', conns: ioConns, type: 'io_connection' });
                            if (valueConns.length > 0) groups.push({ label: 'Value Connections', conns: valueConns, type: 'value' });
                            if (interconns.length > 0) groups.push({ label: 'Interconnections', conns: interconns, type: 'interconnection' });

                            return groups.map((group, gi) => (
                              <div key={gi}>
                                <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em",
                                    color: "var(--color-text-secondary)", marginBottom: 6, paddingLeft: 2 }}>
                                  {group.label}
                                </div>
                                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                  {group.conns.map((c, ci) => {
                                    const origIdx = conns.indexOf(c);

                                    // IO Connection
                                    if (c.conn_type === 'io_connection') {
                                      const toM = editing.members[c.to_member_idx];
                                      if (!toM) return null;
                                      return (
                                        <div key={ci} style={{ display: "flex", alignItems: "center", gap: 6,
                                            padding: "5px 10px", background: "var(--sx-surface-2)",
                                            border: "0.5px solid var(--sx-petrol-border)", borderRadius: "var(--border-radius-md)" }}>
                                          <TagIO />
                                          <button onClick={() => setEditingIoRuleIdx(origIdx)}
                                            title="Edit child blocks"
                                            style={{ border: "none", background: "transparent", cursor: "pointer",
                                              color: "var(--sx-purple)", fontSize: 14, padding: "2px 4px", flexShrink: 0 }}>
                                            <i className="ti ti-edit" />
                                          </button>
                                          <span style={{ fontSize: 12, fontFamily: "var(--font-mono)", color: "var(--color-text-secondary)", flexShrink: 0 }}>
                                            [{c.to_member_idx}] {toM.cm_type_name}
                                          </span>
                                          <span style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>
                                            {c.block_name}·{c.to_var_name}
                                          </span>
                                          <i className="ti ti-arrow-right" style={{ color: "var(--color-text-secondary)", fontSize: 13 }} />
                                          <span style={{ fontSize: 12, fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--sx-petrol-strong)" }}>
                                            {c.prefix || ""}<span style={{ color: "var(--sx-text-disabled)" }}>&lt;tag&gt;</span>{c.suffix || ""}
                                          </span>
                                          {c.dtype && (
                                            <span style={{ padding: "0 5px", borderRadius: 3, fontSize: 10, fontWeight: 700,
                                                background: "var(--sx-petrol-bg)", color: "var(--sx-petrol)", fontFamily: "var(--font-mono)" }}>
                                              {c.dtype}
                                            </span>
                                          )}
                                          {!c.required && (
                                            <span style={{ padding: "0 5px", borderRadius: 3, fontSize: 10,
                                                background: "var(--sx-surface-2)", color: "var(--sx-text-secondary)" }}>optional</span>
                                          )}
                                          {c.childBlocks && c.childBlocks.length > 0 && (
                                            <span style={{ padding: "0 5px", borderRadius: 3, fontSize: 10, fontWeight: 600,
                                                background: "var(--sx-green-bg)", color: "var(--sx-green-strong)", fontFamily: "var(--font-mono)" }}>
                                              +{c.childBlocks.length}
                                            </span>
                                          )}
                                          <div style={{ flex: 1 }} />
                                          <button onClick={() => handleDeleteIoRule(origIdx)}
                                            style={{ border: "none", background: "transparent", cursor: "pointer",
                                              color: "var(--sx-red)", fontSize: 14, padding: "2px 4px" }}>
                                            <i className="ti ti-x" />
                                          </button>
                                        </div>
                                      );
                                    }

                                    // Value connection
                                    const toM = editing.members[c.to_member_idx];
                                    if (!toM) return null;
                                    const toLabel = `${toM.cm_type_name} · ${c.to_var_name}`;

                                    if (c.conn_type === "value") {
                                      const derived = c.value_mode === "derived";
                                      return (
                                        <div key={ci} style={{ display: "flex", alignItems: "center", gap: 6,
                                            padding: "5px 10px", background: "var(--sx-yellow-bg)",
                                            border: "0.5px solid var(--sx-yellow-border)", borderRadius: "var(--border-radius-md)" }}>
                                          <TagVAL />
                                          {derived ? (
                                            <>
                                              <span style={{ fontSize: 12, fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--sx-orange-strong)" }}>
                                                {c.prefix || ""}<span style={{ color: "var(--sx-text-disabled)" }}>&lt;tag&gt;</span>{c.suffix || ""}
                                              </span>
                                              <span style={{ padding: "0 5px", borderRadius: 3, fontSize: 10, fontWeight: 700,
                                                  background: "var(--sx-petrol-bg)", color: "var(--sx-petrol)", fontFamily: "var(--font-mono)" }}>
                                                {c.column}
                                              </span>
                                            </>
                                          ) : (
                                            <span style={{ fontSize: 12, fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--sx-orange-strong)" }}>
                                              {c.static_value}
                                            </span>
                                          )}
                                          <i className="ti ti-arrow-right" style={{ color: "var(--color-text-secondary)", fontSize: 13 }} />
                                          <TagIN />
                                          <span style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{toLabel}</span>
                                          <div style={{ flex: 1 }} />
                                          <button onClick={() => removeConnection(origIdx)}
                                            style={{ border: "none", background: "transparent", cursor: "pointer",
                                              color: "var(--sx-red)", fontSize: 14, padding: "2px 4px" }}>
                                            <i className="ti ti-x" />
                                          </button>
                                        </div>
                                      );
                                    }

                                    // Interconnection
                                    const fromM = editing.members[c.from_member_idx];
                                    if (!fromM) return null;
                                    const fromLabel = `${fromM.cm_type_name} · ${c.from_var_name}`;
                                    return (
                                      <div key={ci} style={{ display: "flex", alignItems: "center", gap: 6,
                                          padding: "5px 10px", background: "var(--color-background-secondary)",
                                          border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)" }}>
                                        <TagOUT />
                                        <span style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{fromLabel}</span>
                                        <i className="ti ti-arrow-right" style={{ color: "var(--color-text-secondary)", fontSize: 13 }} />
                                        <TagIN />
                                        <span style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{toLabel}</span>
                                        <div style={{ flex: 1 }} />
                                        <button onClick={() => removeConnection(origIdx)}
                                          style={{ border: "none", background: "transparent", cursor: "pointer",
                                            color: "var(--sx-red)", fontSize: 14, padding: "2px 4px" }}>
                                          <i className="ti ti-x" />
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            ));
                          })()}
                        </div>
                      )}

                      {/* Child Block Editor Modal (for IO rules) */}
                      {editingIoRuleIdx !== null && editing.connections[editingIoRuleIdx]?.conn_type === 'io_connection' && (
                        (() => {
                          const ioRule = editing.connections[editingIoRuleIdx];
                          const memberIdx = ioRule.to_member_idx;
                          const member = editing.members[memberIdx];
                          const cmTypeName = member?.cm_type_name;
                          // Try ioRulesCache first (has all blocks including non-valid), then cmtProfiles
                          const cachedRules = ioRulesCache[cmTypeName];
                          const cmTypeProfile = cmtProfiles.find(p => p.cmType === cmTypeName);
                          const allBlocks = cachedRules?.blocks || cmTypeProfile?.subBlocks || [];
                          const conditionalBlocks = allBlocks.filter(b => b.isConditional);
                          const memberBlocks = allBlocks.filter(b => b.name !== ioRule.block_name && b.isConditional);
                          const currentChildBlocks = ioRule.childBlocks || [];

                          return (
                            <div style={{
                              position: "fixed", top: 0, left: 0, right: 0, bottom: 0,
                              background: "rgba(0, 0, 40, 0.5)", display: "flex", alignItems: "center", justifyContent: "center",
                              zIndex: 9999
                            }}>
                              <div style={{
                                background: "var(--color-background-primary)", borderRadius: "var(--border-radius-lg)",
                                padding: 20, maxWidth: 500, maxHeight: "80vh", overflow: "auto",
                                boxShadow: "0 20px 25px -5px rgba(0, 0, 40, 0.1)", border: "1px solid var(--color-border-secondary)"
                              }}>
                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                                    Edit Child Blocks: <span style={{ color: "var(--sx-petrol-strong)", fontFamily: "var(--font-mono)" }}>{ioRule.block_name}</span>
                                  </h3>
                                  <button onClick={() => setEditingIoRuleIdx(null)}
                                    style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 20, color: "var(--color-text-secondary)" }}>
                                    ✕
                                  </button>
                                </div>

                                <p style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 16 }}>
                                  When <span style={{ fontWeight: 600, color: "var(--sx-petrol-strong)", fontFamily: "var(--font-mono)" }}>
                                    {ioRule.prefix || ""}&lt;tag&gt;{ioRule.suffix || ""}
                                  </span> is matched in hardware, these child blocks will also be populated.
                                  If the signal is not matched, all these blocks will be omitted.
                                </p>

                                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16,
                                    borderTop: "1px solid var(--color-border-tertiary)", paddingTop: 12 }}>
                                  {memberBlocks.length === 0 ? (
                                    <div style={{ fontSize: 12, color: "var(--color-text-secondary)", padding: "8px 0" }}>
                                      {conditionalBlocks.length === 0
                                        ? "No blocks marked as conditional in this CM type. Mark blocks as conditional in Library → Type Configuration."
                                        : "No other conditional blocks in this CM type."}
                                    </div>
                                  ) : (
                                    memberBlocks.map(block => (
                                      <label key={block.name} style={{
                                        display: "flex", alignItems: "center", gap: 8, padding: 8,
                                        borderRadius: "var(--border-radius-md)", cursor: "pointer",
                                        background: "var(--color-background-secondary)", fontSize: 12
                                      }}>
                                        <input type="checkbox"
                                          checked={currentChildBlocks.includes(block.name)}
                                          onChange={e => {
                                            setEditing(prev => {
                                              const newConnections = [...prev.connections];
                                              const rule = newConnections[editingIoRuleIdx];
                                              if (!rule.childBlocks) rule.childBlocks = [];
                                              if (e.target.checked) {
                                                if (!rule.childBlocks.includes(block.name)) {
                                                  rule.childBlocks.push(block.name);
                                                }
                                              } else {
                                                rule.childBlocks = rule.childBlocks.filter(n => n !== block.name);
                                              }
                                              return { ...prev, connections: newConnections };
                                            });
                                          }}
                                          style={{ cursor: "pointer" }}
                                        />
                                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--sx-petrol-strong)" }}>
                                          {block.name}
                                        </span>
                                        {block.comment && (
                                          <span style={{ color: "var(--color-text-secondary)", fontSize: 11 }}>
                                            — {block.comment}
                                          </span>
                                        )}
                                      </label>
                                    ))
                                  )}
                                </div>

                                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                                  <button onClick={() => setEditingIoRuleIdx(null)}
                                    style={{
                                      padding: "6px 12px", borderRadius: "var(--border-radius-md)",
                                      border: "1px solid var(--color-border-secondary)", background: "var(--color-background-secondary)",
                                      cursor: "pointer", fontSize: 12, fontWeight: 600, color: "var(--color-text-primary)"
                                    }}>
                                    Close
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })()
                      )}

                      {/* Add-connection row */}
                      <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-md)",
                          padding: "10px 12px", background: "var(--color-background-secondary)" }}>

                        {/* Type toggle */}
                        <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
                          <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                              letterSpacing: "0.04em", color: "var(--color-text-secondary)",
                              alignSelf: "center", marginRight: 4 }}>Type:</div>
                          {[
                            { val: "interconnection", icon: "ti-arrows-exchange", label: "Interconnection", desc: "Output → Input", on: "var(--sx-petrol)", bg: "var(--sx-surface-2)", fg: "var(--sx-petrol)" },
                            { val: "value",           icon: "ti-letter-v",        label: "Value",           desc: "Static → Input", on: "var(--sx-orange)", bg: "var(--sx-yellow-bg)", fg: "var(--sx-orange-strong)" },
                            { val: "io",              icon: "ti-plug-connected",   label: "IO Connection",   desc: "Signal → Pin",   on: "var(--sx-petrol-strong)", bg: "var(--sx-petrol-bg)", fg: "var(--sx-petrol-strong)" },
                          ].map(opt => (
                            <button key={opt.val} onClick={() => setWire(w => ({ ...w, type: opt.val, fromIdx: "", fromVar: "", toIdx: "", toVar: "", staticValue: "", valueMode: "static", column: "", prefix: "", suffix: "" }))}
                              style={{ display: "flex", alignItems: "center", gap: 5, padding: "4px 10px",
                                border: `1.5px solid ${wire.type === opt.val ? opt.on : "var(--color-border-secondary)"}`,
                                borderRadius: "var(--border-radius-md)", cursor: "pointer", fontSize: 11, fontWeight: 600,
                                background: wire.type === opt.val ? opt.bg : "var(--color-background-primary)",
                                color: wire.type === opt.val ? opt.fg : "var(--color-text-secondary)",
                              }}>
                              <i className={`ti ${opt.icon}`} />
                              {opt.label}
                              <span style={{ fontWeight: 400, opacity: 0.75, fontSize: 10 }}>({opt.desc})</span>
                            </button>
                          ))}
                        </div>

                        {/* IO Connection fields */}
                        {isIo ? (
                          <>
                            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                              {/* Member */}
                              <div style={{ flex: "0 0 180px" }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--sx-petrol-strong)", marginBottom: 3 }}>Member</div>
                                <select value={ioWire.memberIdx}
                                  onChange={e => setIoWire(w => ({ ...w, memberIdx: e.target.value, paramKey: "" }))}
                                  style={selStyle("var(--sx-petrol)")}>
                                  <option value="">— member —</option>
                                  {editing.members.map((m, mi) => m.cm_type_name ? (
                                    <option key={mi} value={mi}>[{mi}] {m.cm_type_name}</option>
                                  ) : null)}
                                </select>
                              </div>

                              {/* Parameter (block derived automatically) */}
                              <div style={{ flex: 1 }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--sx-petrol-strong)", marginBottom: 3 }}>Parameter</div>
                                <select value={ioWire.paramKey}
                                  onChange={e => setIoWire(w => ({ ...w, paramKey: e.target.value }))}
                                  disabled={!ioParams.length}
                                  style={selStyle("var(--sx-petrol)")}>
                                  <option value="">— parameter (input/output) —</option>
                                  {ioParams.map(v => {
                                    const dir = /output/i.test(v.dir || "") ? "OUT" : /input/i.test(v.dir || "") ? "IN" : "";
                                    return (
                                      <option key={`${v.block_name}>>${v.name}`} value={`${v.block_name}>>${v.name}`}>
                                        {v.block_name}·{v.name}{v.dtype ? ` (${v.dtype})` : ""}{dir ? ` [${dir}]` : ""}
                                      </option>
                                    );
                                  })}
                                </select>
                              </div>

                              {/* Data type — derived (read-only) */}
                              <div style={{ flex: "0 0 80px" }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--color-text-secondary)", marginBottom: 3 }}>Data type</div>
                                <div style={{ padding: "5px 6px", border: "0.5px solid var(--color-border-tertiary)",
                                    borderRadius: "var(--border-radius-md)", fontSize: 11, fontFamily: "var(--font-mono)",
                                    background: "var(--color-background-secondary)",
                                    color: ioDtype ? "var(--color-text-primary)" : "var(--color-text-secondary)",
                                    textAlign: "center", boxSizing: "border-box" }}>
                                  {ioDtype || "—"}
                                </div>
                              </div>

                              {/* Prefix */}
                              <div style={{ flex: "0 0 90px" }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--color-text-secondary)", marginBottom: 3 }}>Prefix</div>
                                <input value={ioWire.prefix}
                                  onChange={e => setIoWire(w => ({ ...w, prefix: e.target.value }))}
                                  placeholder="" style={selStyle("var(--color-border-secondary)")} />
                              </div>

                              {/* Suffix */}
                              <div style={{ flex: "0 0 90px" }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--color-text-secondary)", marginBottom: 3 }}>Suffix</div>
                                <input value={ioWire.suffix}
                                  onChange={e => setIoWire(w => ({ ...w, suffix: e.target.value }))}
                                  placeholder="_GSH" style={selStyle("var(--color-border-secondary)")} />
                              </div>

                              {/* Required */}
                              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11,
                                  paddingBottom: 6, flexShrink: 0, cursor: "pointer" }}
                                title="If unmatched by hardware, this pin's block is omitted from CM export">
                                <input type="checkbox" checked={ioWire.required}
                                  onChange={e => setIoWire(w => ({ ...w, required: e.target.checked }))} />
                                Req
                              </label>

                              <Btn primary onClick={handleAddIoRule} disabled={!canAddIo}
                                style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
                                <i className="ti ti-plus" /> Add
                              </Btn>
                            </div>

                            {/* Signal-name preview */}
                            {ioSelParam && (
                              <div style={{ marginTop: 8, fontSize: 11, fontFamily: "var(--font-mono)",
                                  color: "var(--color-text-secondary)" }}>
                                Signal name: <span style={{ fontWeight: 600, color: "var(--sx-petrol-strong)" }}>
                                  {ioWire.prefix || ""}<span style={{ color: "var(--sx-text-disabled)" }}>XV001</span>{ioWire.suffix || ""}
                                </span> → {ioSelParam.block_name}·{ioSelParam.name}
                              </div>
                            )}
                          </>
                        ) : (!hasAnyValid) ? (
                          <div style={{ fontSize: 12, color: "var(--color-text-secondary)", padding: "4px 2px" }}>
                            No valid variables marked yet. Go to Library → Type Configuration → Inputs or Outputs tab
                            and click the plug icon to expose variables for wiring.
                          </div>
                        ) : (
                          /* Interconnection / Value fields row */
                          <div>
                            {/* Static / Derived slider — only for Value */}
                            {isValue && (
                              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                    letterSpacing: "0.04em", color: "var(--color-text-secondary)" }}>Value source:</div>
                                <div style={{ display: "flex", border: "1px solid var(--color-border-secondary)",
                                    borderRadius: 999, padding: 2, background: "var(--color-background-primary)" }}>
                                  {[
                                    { val: "static",  label: "Static" },
                                    { val: "derived", label: "Derived from IO list" },
                                  ].map(opt => (
                                    <button key={opt.val}
                                      onClick={() => setWire(w => ({ ...w, valueMode: opt.val }))}
                                      style={{ padding: "3px 12px", borderRadius: 999, border: "none", cursor: "pointer",
                                        fontSize: 11, fontWeight: 600,
                                        background: wire.valueMode === opt.val ? "var(--sx-orange-fill)" : "transparent",
                                        color: wire.valueMode === opt.val ? "var(--sx-on-color)" : "var(--color-text-secondary)" }}>
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                          <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>

                            {/* Source — only for Interconnection */}
                            {isInterconn && (
                              <>
                                <div style={{ flex: 1 }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                      letterSpacing: "0.04em", color: "var(--sx-green-strong)", marginBottom: 3 }}>Output from member</div>
                                  <div style={{ display: "flex", gap: 4 }}>
                                    <select value={wire.fromIdx}
                                      onChange={e => setWire(w => ({ ...w, fromIdx: e.target.value, fromVar: "" }))}
                                      style={{ ...selStyle("var(--sx-green-border)"), flex: "0 0 52%" }}>
                                      <option value="">— member —</option>
                                      {editing.members.map((m, mi) => !m.cm_type_name ? null : (
                                        <option key={mi} value={mi}
                                          disabled={(validVarsCache[m.cm_type_name]?.outputs || []).length === 0}>
                                          [{mi}] {m.cm_type_name}{(validVarsCache[m.cm_type_name]?.outputs || []).length === 0 ? " (no valid outputs)" : ""}
                                        </option>
                                      ))}
                                    </select>
                                    <select value={wire.fromVar}
                                      onChange={e => setWire(w => ({ ...w, fromVar: e.target.value }))}
                                      disabled={!fromOutputs.length}
                                      style={{ ...selStyle("var(--sx-green-border)"), flex: 1 }}>
                                      <option value="">— output var —</option>
                                      {fromOutputs.map(v => <option key={v.name} value={v.name}>{v.name}</option>)}
                                    </select>
                                  </div>
                                </div>
                                <div style={{ fontSize: 18, color: "var(--color-text-secondary)", paddingBottom: 4, flexShrink: 0 }}>→</div>
                              </>
                            )}

                            {/* Static value — only for Value + static mode */}
                            {isValue && !isDerived && (
                              <>
                                <div style={{ flex: "0 0 160px" }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                      letterSpacing: "0.04em", color: "var(--sx-orange-strong)", marginBottom: 3 }}>Static value</div>
                                  <input value={wire.staticValue}
                                    onChange={e => setWire(w => ({ ...w, staticValue: e.target.value }))}
                                    placeholder='e.g. 1, true, "text"'
                                    style={{ width: "100%", padding: "5px 6px", border: "0.5px solid var(--sx-yellow)",
                                      borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
                                      background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                                      fontFamily: "var(--font-mono)" }} />
                                </div>
                                <div style={{ fontSize: 18, color: "var(--color-text-secondary)", paddingBottom: 4, flexShrink: 0 }}>→</div>
                              </>
                            )}

                            {/* Derived fields — only for Value + derived mode */}
                            {isDerived && (
                              <>
                                <div style={{ flex: "0 0 90px" }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                      letterSpacing: "0.04em", color: "var(--sx-orange-strong)", marginBottom: 3 }}>Prefix</div>
                                  <input value={wire.prefix}
                                    onChange={e => setWire(w => ({ ...w, prefix: e.target.value }))}
                                    placeholder="" style={selStyle("var(--sx-yellow)")} />
                                </div>
                                <div style={{ flex: "0 0 90px" }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                      letterSpacing: "0.04em", color: "var(--sx-orange-strong)", marginBottom: 3 }}>Suffix</div>
                                  <input value={wire.suffix}
                                    onChange={e => setWire(w => ({ ...w, suffix: e.target.value }))}
                                    placeholder="_PV" style={selStyle("var(--sx-yellow)")} />
                                </div>
                                <div style={{ flex: 1 }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase",
                                      letterSpacing: "0.04em", color: "var(--sx-orange-strong)", marginBottom: 3 }}>Column</div>
                                  <select value={wire.column}
                                    onChange={e => setWire(w => ({ ...w, column: e.target.value }))}
                                    disabled={!ioColumns.length}
                                    style={selStyle("var(--sx-yellow)")}>
                                    <option value="">— IO list column —</option>
                                    {ioColumns.map(h => <option key={h} value={h}>{h}</option>)}
                                  </select>
                                </div>
                                <div style={{ fontSize: 18, color: "var(--color-text-secondary)", paddingBottom: 4, flexShrink: 0 }}>→</div>
                              </>
                            )}

                            {/* Destination — always shown for interconnection/value */}
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: 10, fontWeight: 600, textTransform: "uppercase",
                                  letterSpacing: "0.04em", color: "var(--sx-petrol)", marginBottom: 3 }}>Input to member</div>
                              <div style={{ display: "flex", gap: 4 }}>
                                <select value={wire.toIdx}
                                  onChange={e => setWire(w => ({ ...w, toIdx: e.target.value, toVar: "" }))}
                                  style={{ ...selStyle("var(--sx-petrol-border)"), flex: "0 0 52%" }}>
                                  <option value="">— member —</option>
                                  {editing.members.map((m, mi) => !m.cm_type_name ? null : (
                                    <option key={mi} value={mi}
                                      disabled={(validVarsCache[m.cm_type_name]?.inputs || []).length === 0}>
                                      [{mi}] {m.cm_type_name}{(validVarsCache[m.cm_type_name]?.inputs || []).length === 0 ? " (no valid inputs)" : ""}
                                    </option>
                                  ))}
                                </select>
                                <select value={wire.toVar}
                                  onChange={e => setWire(w => ({ ...w, toVar: e.target.value }))}
                                  disabled={!toInputs.length}
                                  style={{ ...selStyle("var(--sx-petrol-border)"), flex: 1 }}>
                                  <option value="">— input var —</option>
                                  {toInputs.map(v => <option key={v.name} value={v.name}>{v.name}</option>)}
                                </select>
                              </div>
                            </div>

                            <Btn primary onClick={addConnection} disabled={!canAdd}
                              style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
                              <i className="ti ti-plus" /> Add
                            </Btn>
                          </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Save button */}
                <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 12 }}>
                  <Btn primary onClick={handleSave} disabled={busy}>
                    {busy ? "Saving…" : selectedId ? "Save changes" : "Create composite"}
                  </Btn>
                </div>
              </>
            )}
          </div>
        </div>
    </div>
  );
}

// ── Step 4: Instances ────────────────────────────────────────────────────────
// ── Hierarchy helpers ────────────────────────────────────────────────────────
// Sort folders so every row appears after its parent (single-pass insert on the backend).
function topoSortHierarchy(folders) {
  const byParent = {};
  for (const f of folders) (byParent[f.parentId ?? "_root"] ||= []).push(f);
  for (const k of Object.keys(byParent)) byParent[k].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const out = [];
  const walk = (pid) => {
    for (const f of byParent[pid ?? "_root"] || []) { out.push(f); walk(f.id); }
  };
  walk(null);
  return out;
}

// All folders (any level) with breadcrumb labels — for the hierarchy folder picker.
function allFolderOptions(folders) {
  if (!folders?.length) return [];
  const byId = Object.fromEntries(folders.map(f => [f.id, f]));
  const pathOf = (f) => {
    const parts = [];
    let cur = f;
    while (cur) { parts.unshift(cur.name || "(unnamed)"); cur = cur.parentId ? byId[cur.parentId] : null; }
    return parts.join(" / ");
  };
  return topoSortHierarchy(folders).map(f => ({ id: f.id, label: pathOf(f) }));
}

// Leaf folders (no children) returned with breadcrumb labels for selectors.
function leafFolders(folders) {
  if (!folders?.length) return [];
  const byId       = Object.fromEntries(folders.map(f => [f.id, f]));
  const hasChild   = new Set(folders.filter(f => f.parentId).map(f => f.parentId));
  const pathOf = (f) => {
    const parts = [];
    let cur = f;
    while (cur) { parts.unshift(cur.name || "(unnamed)"); cur = cur.parentId ? byId[cur.parentId] : null; }
    return parts.join(" / ");
  };
  return folders
    .filter(f => !hasChild.has(f.id))
    .map(f => ({ id: f.id, label: pathOf(f) }));
}

// ── Step 3: Hierarchy editor ─────────────────────────────────────────────────
function StepHierarchy({ hierarchy, setHierarchy, instances, setInstances, savedProjectName }) {
  function addFolder(parentId = null) {
    const sibs = hierarchy.filter(f => (f.parentId ?? null) === parentId);
    setHierarchy([...hierarchy, {
        id:        newFolderClientId(),
        parentId,
        name:      parentId ? "" : "ProcessCell",
        s88Type:   parentId ? "" : "ProcessCell",
        sortOrder: sibs.length,
    }]);
  }
  function updateFolder(id, key, value) {
    setHierarchy(hierarchy.map(f => f.id === id ? { ...f, [key]: value } : f));
  }
  function deleteFolder(id) {
    // Collect the subtree.
    const drop = new Set([id]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const f of hierarchy) {
          if (f.parentId && drop.has(f.parentId) && !drop.has(f.id)) { drop.add(f.id); changed = true; }
        }
    }
    const affected = instances.filter(i => drop.has(i.folderId));
    if (affected.length && !window.confirm(`${affected.length} instance(s) are assigned to this folder or its descendants. Removing will clear their folder assignment. Continue?`)) return;
    setHierarchy(hierarchy.filter(f => !drop.has(f.id)));
    setInstances(instances.map(i => drop.has(i.folderId) ? { ...i, folderId: "" } : i));
  }

  const roots = hierarchy.filter(f => f.parentId == null);
  const units = hierarchy.filter(f => f.s88Type === 'Unit').sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  return (
    <div style={{ display: "flex", gap: "1.5rem", height: "100%", minHeight: 0 }}>
      {/* Left side: hierarchy editor (50%) */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div style={{ marginBottom: "1rem" }}>
          <div style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 4 }}>
            Plant hierarchy {savedProjectName && <span style={{ color: "var(--color-text-secondary)", fontWeight: 400 }}>· {savedProjectName}</span>}
          </div>
          <div style={{ fontSize: 13, color: "var(--color-text-secondary)" }}>
            Build the ISA S88 tree. CM instances are assigned to leaf folders on the next step.
            Leave empty to fall back to a single auto-created Process cell.
          </div>
        </div>

        {hierarchy.length === 0 ? (
          <div style={{ border: "1.5px dashed var(--color-border-secondary)", borderRadius: "var(--border-radius-lg)",
              padding: "2rem", textAlign: "center", color: "var(--color-text-secondary)", fontSize: 13, marginBottom: "1rem" }}>
            No hierarchy yet — leave empty for default, or click "Add root folder" below
          </div>
        ) : (
          <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-lg)",
              padding: "0.5rem 0.75rem", marginBottom: "1rem", flex: 1, overflow: "auto" }}>
            {roots.map(r => (
              <FolderRow key={r.id} folder={r} all={hierarchy} depth={0}
                onAdd={addFolder} onUpdate={updateFolder} onDelete={deleteFolder} />
            ))}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-start" }}>
          <Btn onClick={() => addFolder(null)}><i className="ti ti-plus" /> Add root folder</Btn>
        </div>
      </div>

      {/* Right side: Units summary (50%) */}
      <div style={{ flex: 1, minWidth: 0, borderLeft: "0.5px solid var(--color-border-tertiary)", paddingLeft: "1.5rem", display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: "0.75rem" }}>
          Equipments (Units)
        </div>
        {units.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--color-text-secondary)", fontStyle: "italic" }}>
            No units defined yet
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", flex: 1, overflow: "auto" }}>
            {units.map(u => (
              <div key={u.id} style={{
                padding: "10px",
                background: "var(--color-background-secondary)",
                borderRadius: "4px",
                border: "0.5px solid var(--color-border-secondary)",
                color: "var(--color-text-primary)"
              }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: "6px" }}>
                  {u.name}
                </div>
                <input value={u.description || ""} onChange={e => updateFolder(u.id, "description", e.target.value)}
                  placeholder="Description"
                  style={{ width: "100%", padding: "4px 6px", border: "0.5px solid var(--color-border-secondary)",
                    borderRadius: "4px", fontSize: 11, fontFamily: "var(--font-sans)",
                    background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FolderRow({ folder, all, depth, onAdd, onUpdate, onDelete }) {
  const [expanded, setExpanded] = useState(true);
  const children = all.filter(f => f.parentId === folder.id);
  const isUnit = folder.s88Type === 'Unit';
  const hasChildren = children.length > 0;

  return (
    <div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 0",
            paddingLeft: depth * 18 }}>
          {hasChildren ? (
            <button onClick={() => setExpanded(!expanded)} title="Toggle folder"
              style={{ background: "transparent", border: "none", cursor: "pointer",
                color: "var(--color-text-secondary)", fontSize: 12, padding: 0, width: 14, height: 14, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <i className={`ti ti-${expanded ? 'chevron-down' : 'chevron-right'}`} />
            </button>
          ) : (
            <div style={{ width: 14 }} />
          )}
          <i className="ti ti-folder" style={{ fontSize: 14, color: "var(--color-text-secondary)" }} />
          <input value={folder.name} onChange={e => onUpdate(folder.id, "name", e.target.value)}
            placeholder="folder name"
            style={{ flex: 1, padding: "3px 8px", border: "0.5px solid var(--color-border-secondary)",
              borderRadius: "var(--border-radius-md)", fontSize: 12, fontFamily: "var(--font-mono)",
              background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
          <select value={folder.s88Type || ""} onChange={e => onUpdate(folder.id, "s88Type", e.target.value)}
            style={{ width: 110, padding: "3px 6px", border: "0.5px solid var(--color-border-secondary)",
              borderRadius: "var(--border-radius-md)", fontSize: 12,
              background: "var(--color-background-primary)", color: "var(--color-text-primary)" }}>
            {S88_TYPES.map(t => <option key={t} value={t}>{t || "— plain —"}</option>)}
          </select>
          <button onClick={() => onAdd(folder.id)} title="Add subfolder"
            style={{ background: "transparent", border: "0.5px solid var(--color-border-secondary)", cursor: "pointer",
              color: "var(--color-text-secondary)", fontSize: 12, padding: "2px 6px", borderRadius: "var(--border-radius-md)" }}>
            <i className="ti ti-plus" />
          </button>
          <button onClick={() => onDelete(folder.id)} title="Delete folder"
            style={{ background: "transparent", border: "none", cursor: "pointer",
              color: "var(--color-text-secondary)", fontSize: 14, padding: 0 }}>
            <i className="ti ti-trash" />
          </button>
        </div>
        {expanded && children.map(c => (
          <FolderRow key={c.id} folder={c} all={all} depth={depth + 1}
            onAdd={onAdd} onUpdate={onUpdate} onDelete={onDelete} />
        ))}
    </div>
  );
}

// ── Instance row (shared across tabs) ────────────────────────────────────────
// ── Composite instance creation modal ────────────────────────────────────────
function CompositeInstanceModal({ compositeCmTypes, folderOptions, userProjects, onConfirm, onCancel, getCompositeCmType }) {
  const [compositeId, setCompositeId] = useState(compositeCmTypes[0]?.id?.toString() || "");
  const [baseName,    setBaseName]    = useState("");
  const [rootFolderId, setRootFolderId] = useState(folderOptions[0]?.id || "");
  const [userProject, setUserProject] = useState(userProjects[0] || "");
  const [compDetail,  setCompDetail]  = useState(null); // full detail with members[]
  const [memberFolders, setMemberFolders] = useState({}); // memberIdx -> folderId

  const inputSx = { padding: "4px 8px", border: "0.5px solid var(--color-border-secondary)",
    borderRadius: "var(--border-radius-md)", fontSize: 12, fontFamily: "var(--font-mono)",
    background: "var(--color-background-primary)", color: "var(--color-text-primary)", width: "100%" };

  // Load full detail (with members) whenever the selected composite changes
  useEffect(() => {
    if (!compositeId) { setCompDetail(null); setMemberFolders({}); return; }
    getCompositeCmType(parseInt(compositeId)).then(d => {
      setCompDetail(d);
      // Initialize each member with the root folder
      const folders = {};
      (d.members || []).forEach((_, i) => {
        folders[i] = rootFolderId;
      });
      setMemberFolders(folders);
    }).catch(() => { setCompDetail(null); setMemberFolders({}); });
  }, [compositeId]);

  // Update member folders when root folder changes
  useEffect(() => {
    setMemberFolders(prev => {
      const updated = { ...prev };
      (compDetail?.members || []).forEach((_, i) => {
        updated[i] = rootFolderId;
      });
      return updated;
    });
  }, [rootFolderId, compDetail?.members.length]);

  const handleMemberFolderChange = (memberIdx, folderId) => {
    setMemberFolders(prev => ({ ...prev, [memberIdx]: folderId }));
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 40, 0.4)", display: "flex",
          alignItems: "center", justifyContent: "center", zIndex: 999 }}>
        <div style={{ background: "var(--color-background-primary)", borderRadius: "var(--border-radius-lg)",
            padding: 20, width: 560, display: "flex", flexDirection: "column", gap: 12,
            boxShadow: "0 8px 32px rgba(0, 0, 40, 0.18)", maxHeight: "90vh", overflowY: "auto" }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Add Composite CM Instances</div>

          <div>
            <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Composite Type</div>
            <select value={compositeId} onChange={e => setCompositeId(e.target.value)} style={inputSx}>
              {compositeCmTypes.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div>
            <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>
              Base name (instrument / tag name)
            </div>
            <input value={baseName} onChange={e => setBaseName(e.target.value)}
              placeholder="e.g. TAG_001" autoFocus style={inputSx} />
          </div>

          <div>
            <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>User Project</div>
            <select value={userProject} onChange={e => setUserProject(e.target.value)} style={inputSx}>
              <option value="">— none —</option>
              {userProjects.map(up => <option key={up} value={up}>{up}</option>)}
            </select>
          </div>

          {/* Member folder assignments */}
          {baseName && compDetail && (compDetail.members || []).length > 0 && (
            <div style={{ background: "var(--color-background-secondary)", borderRadius: "var(--border-radius-md)",
                padding: "12px 14px", fontSize: 11 }}>
              <div style={{ fontWeight: 600, color: "var(--color-text-secondary)", marginBottom: 10,
                  textTransform: "uppercase", letterSpacing: "0.04em" }}>Member Placement</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {(compDetail.members || []).map((m, i) => {
                  const name = m.is_primary
                    ? baseName
                    : `${m.name_prefix || ""}${baseName}${m.name_suffix || ""}`;
                  return (
                    <div key={i}>
                      <div style={{ fontSize: 10, fontWeight: 600, marginBottom: 4, fontFamily: "var(--font-mono)" }}>
                        {m.cm_type_name || "—"}
                        <span style={{ marginLeft: 6, color: "var(--color-text-secondary)", fontWeight: 400 }}>
                          {name}
                          {m.is_primary && <span style={{ marginLeft: 4 }}>(primary)</span>}
                        </span>
                      </div>
                      <select
                        value={memberFolders[i] || ""}
                        onChange={e => handleMemberFolderChange(i, e.target.value)}
                        style={{ ...inputSx, fontSize: 11 }}>
                        <option value="">(none — top level)</option>
                        {folderOptions.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Btn onClick={onCancel}>Cancel</Btn>
            <Btn primary disabled={!baseName.trim() || !compositeId}
              onClick={() => onConfirm({
                compositeId: parseInt(compositeId),
                baseName: baseName.trim(),
                memberFolders,
                userProject
              })}>
              <i className="ti ti-plus" /> Add Instances
            </Btn>
          </div>
        </div>
    </div>
  );
}

function InstanceRow({
  inst, idx, total, profile, cmtProfiles, userProjects, folderOptions, hasHierarchy,
  updateInstance, removeInstance, isSelected, onSelect, isDuplicateName,
}) {
  const cols = "32px 32px 160px 1fr 80px 110px 1fr 32px";
  const isEM = profile?.libType === "EquipmentModule" || profile?.libType === "EquipmentPhase";
  return (
    <div
        onClick={() => isEM && onSelect(inst.id)}
        style={{
          display: "grid", gridTemplateColumns: cols,
          padding: "5px 10px", alignItems: "center", gap: 4,
          borderBottom: idx < total - 1 ? "0.5px solid var(--color-border-tertiary)" : "none",
          cursor: isEM ? "pointer" : "default",
          background: isSelected ? "var(--sx-surface-2)" : "transparent",
        }}>
        {/* # */}
        <div style={{ fontSize: 11, color: "var(--color-text-secondary)", textAlign: "right", paddingRight: 4, fontFamily: "var(--font-mono)" }}>
          {idx + 1}
        </div>
        {/* row selector indicator for EM/EPH */}
        <div style={{ display: "flex", justifyContent: "center" }}>
          {isEM && (
            <div style={{ width: 6, height: 6, borderRadius: "50%",
              background: isSelected ? "var(--color-text-primary)" : "var(--color-border-secondary)" }} />
          )}
        </div>
        {/* Type dropdown */}
        <select value={inst.profileId} onClick={e => e.stopPropagation()}
          onChange={e => updateInstance(inst.id, "profileId", e.target.value)}
          style={{ width: "100%", padding: "3px 5px", border: "0.5px solid var(--color-border-secondary)",
            borderRadius: "var(--border-radius-md)", fontSize: 11, fontFamily: "var(--font-mono)",
            background: "var(--color-background-primary)", color: "var(--color-text-primary)" }}>
          {cmtProfiles
            .filter(p => !profile?.libType || p.libType === profile.libType)
            .map(p => <option key={p.id} value={p.id}>{p.cmType}</option>)}
        </select>
        {/* Instance name */}
        <input value={inst.instanceName} onClick={e => e.stopPropagation()}
          onChange={e => updateInstance(inst.id, "instanceName", e.target.value)}
          title={isDuplicateName ? "Duplicate name — must be unique" : undefined}
          style={{ width: "100%", padding: "3px 7px",
            border: `0.5px solid ${isDuplicateName ? "var(--sx-red)" : "var(--color-border-secondary)"}`,
            borderRadius: "var(--border-radius-md)", fontSize: 11, fontFamily: "var(--font-mono)",
            background: isDuplicateName ? "var(--sx-surface-2)" : "var(--color-background-primary)",
            color: "var(--color-text-primary)" }} />
        {/* Sampling time */}
        <input value={inst.samplingTime} onClick={e => e.stopPropagation()}
          onChange={e => updateInstance(inst.id, "samplingTime", e.target.value)}
          style={{ width: "100%", padding: "3px 5px", border: "0.5px solid var(--color-border-secondary)",
            borderRadius: "var(--border-radius-md)", fontSize: 11,
            background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
        {/* User project */}
        <select value={inst.userProject || ""} onClick={e => e.stopPropagation()}
          onChange={e => updateInstance(inst.id, "userProject", e.target.value)}
          style={{ width: "100%", padding: "3px 5px", border: "0.5px solid var(--color-border-secondary)",
            borderRadius: "var(--border-radius-md)", fontSize: 11, fontFamily: "var(--font-mono)",
            background: inst.userProject ? "var(--color-background-primary)" : "var(--sx-yellow-bg)",
            color: "var(--color-text-primary)" }}>
          <option value="">— pick —</option>
          {userProjects.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        {/* Folder — any hierarchy level, not just leaves */}
        <select value={inst.folderId || ""} onClick={e => e.stopPropagation()}
          onChange={e => updateInstance(inst.id, "folderId", e.target.value)}
          disabled={!hasHierarchy}
          style={{ width: "100%", padding: "3px 5px", border: "0.5px solid var(--color-border-secondary)",
            borderRadius: "var(--border-radius-md)", fontSize: 11, fontFamily: "var(--font-mono)",
            background: !hasHierarchy ? "var(--color-background-secondary)"
              : (inst.folderId ? "var(--color-background-primary)" : "var(--sx-yellow-bg)"),
            color: "var(--color-text-primary)" }}>
          <option value="">{hasHierarchy ? "— pick —" : "(default)"}</option>
          {folderOptions.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
        {/* Delete */}
        <button onClick={e => { e.stopPropagation(); removeInstance(inst.id); }}
          style={{ background: "transparent", border: "none", cursor: "pointer",
            color: "var(--color-text-secondary)", fontSize: 14, padding: 0, justifySelf: "center" }}>
          <i className="ti ti-trash" />
        </button>
    </div>
  );
}

// ── Role assignment panel (right pane for EM/EPH) ─────────────────────────────
function RolePanel({ inst, profile, instances, cmtProfiles, updateInstanceRole }) {
  if (!inst) {
    return (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%",
            color: "var(--color-text-secondary)", fontSize: 12 }}>
          Select an instance to view role assignments
        </div>
    );
  }
  const rolesLoaded = profile?.roles !== null && profile?.roles !== undefined;
  const roles = profile?.roles || [];
  const isEPH = profile?.libType === "EquipmentPhase";

  return (
    <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10, height: "100%", overflowY: "auto" }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, fontFamily: "var(--font-sans)" }}>{inst.instanceName}</div>
          <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginTop: 1 }}>
            {profile?.cmType} · {isEPH ? "Equipment Phase" : "Equipment Module"}
          </div>
        </div>
        <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em",
            color: "var(--color-text-secondary)", borderBottom: "0.5px solid var(--color-border-tertiary)", paddingBottom: 4 }}>
          Role Assignments
        </div>
        {!rolesLoaded ? (
          <div style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Loading roles…</div>
        ) : roles.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>No roles defined in library for this type.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {roles.map(role => {
              const roleKind = profile?.roleKindMap?.[role] || 'cm';
              const expectedLibType = roleKind === 'em' ? 'EquipmentModule' : 'ControlModule';
              const assigned = inst.roleAssignments?.[role] || "";
              const options = instances.filter(i => {
                if (i.id === inst.id) return false;
                const p = cmtProfiles.find(x => x.id === i.profileId);
                return p?.libType === expectedLibType || (!p?.libType && roleKind === 'cm');
              });
              return (
                <div key={role}>
                  <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--color-text-secondary)", marginBottom: 3 }}>
                    {role}
                    <span style={{ marginLeft: 6, fontSize: 10, padding: "1px 5px", borderRadius: 4,
                      background: roleKind === 'em' ? "var(--sx-petrol-bg)" : "var(--color-background-secondary)",
                      color: roleKind === 'em' ? "var(--sx-petrol-strong)" : "var(--color-text-secondary)" }}>
                      {roleKind === 'em' ? 'EM' : 'CM'}
                    </span>
                  </div>
                  <select value={assigned}
                    onChange={e => updateInstanceRole(inst.id, role, e.target.value)}
                    style={{ width: "100%", padding: "4px 7px", border: "0.5px solid var(--color-border-secondary)",
                      borderRadius: "var(--border-radius-md)", fontSize: 12, fontFamily: "var(--font-mono)",
                      background: assigned ? "var(--color-background-primary)" : "var(--sx-yellow-bg)",
                      color: "var(--color-text-primary)" }}>
                    <option value="">— unassigned —</option>
                    {options.map(i => <option key={i.id} value={i.instanceName}>{i.instanceName} ({i.profileId})</option>)}
                  </select>
                </div>
              );
            })}
          </div>
        )}
    </div>
  );
}

// ── Instance sub-tab (list + optional role panel) ─────────────────────────────
function InstanceTab({ libType, label, instances, cmtProfiles, userProjects, hwControllers, folderOptions, hasHierarchy,
    addInstance, removeInstance, removeInstances, updateInstance, updateInstanceRole, ensureLoaded, savedProjectId, saveProjectNow, setError = () => {}, getCompositeCmType, extractMemberConnections, setInstances, compositeCmTypes, valveCommands, loadProjectIntoState,
    reconData, setReconData, reconModal, setReconModal, reconSummary, setReconSummary,
    onAddComposite, onRunReconciliation, onViewOverview }) {
  const [selectedId, setSelectedId] = useState(null);
  // Server-backed Instances grid (read-only "Server view"); stable identity so the grid datasource is not rebuilt each render.
  const gridServerApi = useMemo(() => (savedProjectId ? {
    query: (body) => queryGrid(savedProjectId, 'instances', body),
    distinct: (col, search, limit) => getGridDistinct(savedProjectId, 'instances', col, search, limit),
  } : undefined), [savedProjectId]);
  const [mapInst, setMapInst] = useState(null);   // instance whose signal-mapping modal is open
  const [exportPreview, setExportPreview] = useState(null); // instance for export preview { projectId, instanceName, cmTypeName }
  const [connResult, setConnResult] = useState(null); // last "Generate Connections" outcome
  const [connStatus, setConnStatus] = useState({});   // instanceName → { real, dummy, total }

  // Load per-instance reconciliation counts for the grid's Connections column.
  async function loadConnStatus() {
    if (!savedProjectId) { setConnStatus({}); return; }
    try {
        const r = await getConnectionIOs(savedProjectId);
        const byInst = {};
        for (const io of (r.ios || [])) {
          const s = (byInst[io.instance_name] ||= { real: 0, dummy: 0, total: 0 });
          s.total++;
          if (io.status === "real") s.real++; else s.dummy++;
        }
        setConnStatus(byInst);
    } catch { setConnStatus({}); }
  }
  useEffect(() => { loadConnStatus(); }, [savedProjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Memoized — this used to be a plain filter recomputed on every render
  // (every keystroke/edit anywhere in the grid calls setInstances upstream),
  // doing an O(instances x profiles) scan each time. At a few thousand
  // instances that was enough synchronous work per render to make typing
  // and editing visibly laggy.
  const tabInstances = useMemo(
    () => instances.filter(i => {
      const p = cmtProfiles.find(x => x.id === i.profileId);
      return p?.libType === libType;
    }),
    [instances, cmtProfiles, libType]
  );
  const showRolePane = libType === "EquipmentModule" || libType === "EquipmentPhase";

  const selectedInst = showRolePane ? tabInstances.find(i => i.id === selectedId) : null;
  const selectedProfile = selectedInst ? cmtProfiles.find(p => p.id === selectedInst.profileId) : null;

  // Auto-select first row when list changes and nothing is selected
  useEffect(() => {
    if (showRolePane && !selectedId && tabInstances.length > 0) {
        setSelectedId(tabInstances[0].id);
    }
    if (selectedId && !tabInstances.find(i => i.id === selectedId)) {
        setSelectedId(tabInstances[0]?.id || null);
    }
  }, [tabInstances.length]);

  // Eagerly load roles for EM/EPH instances. Depends on cmtProfiles (not just
  // tabInstances.length) because loadProjectIntoState — called after actions
  // like "Generate Connections" — rebuilds cmtProfiles from scratch with
  // roles:null for every profile, which otherwise left the role panel stuck
  // on "Loading roles…" until an unrelated re-render (e.g. switching tabs)
  // happened to call ensureLoaded again.
  useEffect(() => {
    for (const inst of tabInstances) {
        const p = cmtProfiles.find(x => x.id === inst.profileId);
        if (p && (p.libType === "EquipmentModule" || p.libType === "EquipmentPhase") && p.roles === null) {
          ensureLoaded(inst.profileId);
        }
    }
  }, [tabInstances.length, cmtProfiles]);

  return (
    <div style={{ display: "flex", flex: 1, overflow: "hidden", minHeight: 0 }}>
        {/* List pane — AG Grid */}
        <div style={{ flex: showRolePane ? "0 0 62%" : 1, display: "flex", flexDirection: "column",
            borderRight: showRolePane ? "0.5px solid var(--color-border-tertiary)" : "none", overflow: "hidden" }}>
          {connResult && (
            <div style={{
              margin: "8px 12px 0", padding: "8px 12px", borderRadius: 4, fontSize: 13,
              display: "flex", alignItems: "center", gap: 8,
              background: connResult.ok ? "var(--sx-surface-3)" : "var(--sx-red-bg)",
              border: `1px solid ${connResult.ok ? "var(--sx-green-border)" : "#e88"}`,
              color: connResult.ok ? "var(--sx-green-strong)" : "var(--sx-red-strong)",
            }}>
              <span style={{ flex: 1 }}>
                {connResult.ok ? (
                  <>
                    <b>{connResult.real}</b> connected to hardware,{" "}
                    <b>{connResult.dummy}</b> unmatched (stay dummy)
                    {connResult.conflicts?.length > 0 &&
                      ` · ${connResult.conflicts.length} duplicate symbol${connResult.conflicts.length !== 1 ? "s" : ""} (bound first)`}
                    {connResult.warnings?.length > 0 &&
                      ` · ${connResult.warnings.length} type warning${connResult.warnings.length !== 1 ? "s" : ""}`}
                    {!connResult.importIds?.length && " · no hardware import found"}
                  </>
                ) : (
                  <>Connection generation failed: {connResult.message}</>
                )}
              </span>
              <button onClick={() => setConnResult(null)}
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 16, color: "inherit", lineHeight: 1 }}
                title="Dismiss">×</button>
            </div>
          )}
          <InstancesGrid
            libType={libType}
            serverApi={gridServerApi}
            rowData={tabInstances}
            cmtProfiles={cmtProfiles}
            userProjects={userProjects}
            hwControllers={hwControllers}
            folderOptions={folderOptions}
            onRowUpdate={(id, field, value) => updateInstance(id, field, value)}
            onRowDelete={(id) => removeInstance(id)}
            onBulkDelete={(ids) => removeInstances(ids)}
            onRowAdd={() => addInstance(libType)}
            onRowSelect={showRolePane ? (id) => setSelectedId(id === selectedId ? null : id) : undefined}
            selectedId={selectedId}
            onMapSignals={savedProjectId ? async (id) => {
              const inst = tabInstances.find(i => i.id === id);
              if (!inst) return;
              await ensureLoaded(inst.profileId);
              // Hydrate connections if marked for lazy loading (composite member with
              // empty connections — manually created or from a pre-fix save). We must
              // resolve the hydrated instance BEFORE opening the modal, otherwise the
              // modal receives the stale object with no connections and the DUMMY
              // badge / derived signal name never appear.
              let openInst = inst;
              // Always re-hydrate composite member connections when opening Parameters modal,
              // so that any new IO rules added to the composite type are picked up
              if (inst.compositeId != null && inst.memberIdx != null) {
                try {
                  const detail = await getCompositeCmType(inst.compositeId);
                  const connections = extractMemberConnections(detail, inst.memberIdx);
                  openInst = { ...inst, connections, _needsConnections: false };
                  setInstances(prev => prev.map(i => (i.id === inst.id ? openInst : i)));
                } catch (e) {
                  setError(e.message);
                }
              }
              setMapInst(openInst);
            } : undefined}
            onGenerateConnections={savedProjectId ? async () => {
              setConnResult(null);
              try {
                // Persist pending instance edits first so reconciliation reads the
                // latest connections from the DB (the normal save is debounced).
                if (saveProjectNow) await saveProjectNow();
                const r = await generateConnections(savedProjectId);
                setConnResult({ ok: true, ...r });
                await loadConnStatus();
                // Reload instances to reflect any auto-assigned roles from connection generation
                if (savedProjectId && loadProjectIntoState) await loadProjectIntoState(savedProjectId);
              } catch (e) {
                setConnResult({ ok: false, message: e.message });
              }
            } : undefined}
            connStatusByInstance={savedProjectId ? connStatus : undefined}
            reconciliationDataByInstance={savedProjectId ? reconData : undefined}
            onViewExportedBlocks={savedProjectId ? (id) => {
              const inst = tabInstances.find(i => i.id === id);
              if (inst) {
                setExportPreview({
                  projectId: savedProjectId,
                  instanceName: inst.instanceName,
                  cmTypeName: inst.profileId
                });
              }
            } : undefined}
            onAddComposite={onAddComposite}
            onRunReconciliation={onRunReconciliation}
            onViewOverview={onViewOverview}
          />
        </div>

        {mapInst && (
          <SignalMappingModal
            projectId={savedProjectId}
            instance={mapInst}
            profile={cmtProfiles.find(p => p.id === mapInst.profileId)}
            compositeCmTypes={compositeCmTypes}
            getCompositeCmType={getCompositeCmType}
            valveCommands={valveCommands}
            onClose={(success, data) => {
              if (success && data?.values) {
                const updatedConnections = (mapInst.connections || []).map(conn => {
                  if (conn.conn_type === 'value' && conn.target_pin && data.values[conn.target_pin] !== undefined) {
                    return { ...conn, static_value: data.values[conn.target_pin] };
                  }
                  return conn;
                });
                setInstances(prev => prev.map(i =>
                  i.id === mapInst.id ? { ...mapInst, connections: updatedConnections } : i
                ));
              }
              setMapInst(null);
            }}
          />
        )}

        {exportPreview && (
          <ExportPreviewModal
            projectId={exportPreview.projectId}
            instanceName={exportPreview.instanceName}
            cmTypeName={exportPreview.cmTypeName}
            onClose={() => setExportPreview(null)}
            onOpenParameters={() => {
              setMapInst(tabInstances.find(i => i.instanceName === exportPreview.instanceName) || null);
              setExportPreview(null);
            }}
          />
        )}

        {/* Role panel — only for EM / EPH */}
        {showRolePane && (
          <div style={{ flex: "0 0 38%", overflow: "hidden", background: "var(--color-background-secondary)" }}>
            <RolePanel inst={selectedInst} profile={selectedProfile}
              instances={instances} cmtProfiles={cmtProfiles}
              updateInstanceRole={updateInstanceRole} />
          </div>
        )}
      </div>
  );
}

function StepInstances({ instances, cmtProfiles, userProjects, savedProjectName, savedProjectId,
    hwControllers,
    hierarchy, compositeCmTypes, addInstance, removeInstance, removeInstances, updateInstance,
    updateInstanceRole, addCompositeInstances, ensureLoaded, loading, generating, saveProjectNow, onGenerate, setError,
    getCompositeCmType, extractMemberConnections, valveCommands, setInstances, loadProjectIntoState }) {
  const noUserProjects = !userProjects?.length;
  const folderOptions  = allFolderOptions(hierarchy || []);
  const hasHierarchy   = (hierarchy?.length || 0) > 0;
  const folderMissing  = hasHierarchy && instances.some(i => !i.folderId);
  // Every instance must name a controller — generation routes each one to that
  // controller's <Device>. An unassigned instance would silently land nowhere,
  // so block generation and name the offenders instead of guessing a default.
  const unassignedInstances = useMemo(
    () => instances.filter(i => !i.hwControllerId).map(i => i.instanceName),
    [instances]
  );
  const controllerMissing = unassignedInstances.length > 0;
  // Map raw hw_controllers rows to the {id, name, userProject} shape InstancesGrid expects.
  const controllerOptions = useMemo(() => (hwControllers || []).map(c => ({
    id: String(c.id),
    name: c.T16_Controller_TagName || `Controller #${c.id}`,
    userProject: c.user_project || null,
  })), [hwControllers]);
  const [compModal, setCompModal] = useState(false);
  const [reconData, setReconData] = useState({});
  const [reconInstances, setReconInstances] = useState([]);
  const [reconModal, setReconModal] = useState(false);
  const [reconSummary, setReconSummary] = useState({});
  const [runningRecon, setRunningRecon] = useState(false);
  const [reconLoading, setReconLoading] = useState(false);

  // Sub-tab state: CM | EM | EPH
  const [instTab, setInstTab] = useState("ControlModule");
  const INST_TABS = [
    { key: "ControlModule",   label: "CM",  color: "var(--sx-petrol-strong)", bg: "var(--sx-petrol-bg)" },
    { key: "EquipmentModule", label: "EM",  color: "var(--sx-green-strong)", bg: "var(--sx-green-bg)" },
    { key: "EquipmentPhase",  label: "EPH", color: "var(--sx-purple-strong)", bg: "var(--sx-purple-bg)" },
    // Not an instance type — no count badge, and it renders the audit feed rather
    // than an InstanceTab.
    { key: "__audit", label: "Audit Log", color: "var(--sx-orange-strong)", bg: "var(--sx-yellow-bg)", noCount: true },
  ];

  const countOf = libType => instances.filter(i => cmtProfiles.find(p => p.id === i.profileId)?.libType === libType).length;

  async function loadReconData() {
    if (!savedProjectId) { setReconData({}); setReconInstances([]); setReconSummary({}); return; }
    setReconLoading(true);
    try {
      const { summary, instances: insts } = await getReconciliationInstances(savedProjectId);
      setReconSummary(summary || {});
      setReconInstances(insts || []);
      const byName = {};
      for (const inst of (insts || [])) {
        byName[inst.instanceName] = {
          status: inst.reconciliationStatus,
          isImported: inst.isImported,
          isGenerated: inst.isGenerated,
          acceptedAt: inst.acceptedAt,
          acceptedBy: inst.acceptedBy,
        };
      }
      setReconData(byName);
    } catch (err) {
      console.error('Failed to load reconciliation data:', err);
      setReconData({}); setReconInstances([]); setReconSummary({});
    } finally {
      setReconLoading(false);
    }
  }

  useEffect(() => { loadReconData(); }, [savedProjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-read the DB whenever the grid's contents change. removeInstance() lives in a
  // parent component and deletes rows without touching reconInstances, so without
  // this the orphan diff below compares against a pre-delete snapshot and reports
  // every just-deleted instance as an orphan. Keyed on the name list (not the array
  // identity) so unrelated re-renders and in-place field edits don't refetch.
  const instanceNameKey = useMemo(
    () => instances.map(i => i.instanceName).sort().join(' '),
    [instances]
  );
  useEffect(() => {
    if (savedProjectId) loadReconData();
  }, [instanceNameKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleRunReconciliation() {
    if (!savedProjectId || runningRecon) return;
    setRunningRecon(true);
    try {
      await runReconciliation(savedProjectId);
      await loadReconData();
    } catch (err) {
      console.error('Reconciliation failed:', err);
      setError(err.message);
    } finally {
      setRunningRecon(false);
    }
  }

  // Rows that exist in project_instances but are absent from this grid. The grid
  // renders local state, so such rows are unreachable by removeInstance() — they
  // survive "delete all" and then trip the workflow's duplicate-name gate with
  // `Instance "X" already exists in project`. reconInstances is the live DB read.
  const [purgingOrphans, setPurgingOrphans] = useState(false);
  const orphanNames = useMemo(() => {
    // Suppress while a read is in flight: reconInstances is still the pre-delete
    // snapshot until it resolves, and showing it would name rows that are already
    // gone. Better to show nothing for a moment than to accuse the wrong rows.
    if (!savedProjectId || reconLoading || !reconInstances.length) return [];
    const shown = new Set(instances.map(i => i.instanceName));
    return reconInstances.map(r => r.instanceName).filter(n => n && !shown.has(n));
  }, [reconInstances, instances, savedProjectId, reconLoading]);

  async function handlePurgeOrphans() {
    if (!savedProjectId || !orphanNames.length || purgingOrphans) return;
    if (!window.confirm(
      `Permanently delete ${orphanNames.length} orphaned instance(s) from the database?\n\n`
      + orphanNames.join(', ')
      + '\n\nThis also removes their IOs, derived values, matrix overrides, signal '
      + 'mappings and resolved connections. This cannot be undone.'
    )) return;
    setPurgingOrphans(true);
    try {
      // One bulk request instead of one DELETE per orphan — the previous
      // sequential per-name loop was slow the same way multi-select delete was.
      await deleteProjectInstances(savedProjectId, orphanNames);
      await loadReconData();
    } catch (err) {
      setError(`Failed to delete orphans: ${err.message}`);
    } finally {
      setPurgingOrphans(false);
    }
  }

  const commonTabProps = { instances, cmtProfiles, userProjects, hwControllers: controllerOptions, folderOptions, hasHierarchy,
    addInstance, removeInstance, removeInstances, updateInstance, updateInstanceRole, ensureLoaded, savedProjectId,
    saveProjectNow, setError, getCompositeCmType, extractMemberConnections, setInstances, compositeCmTypes, valveCommands, loadProjectIntoState,
    reconData, setReconData, reconModal, setReconModal, reconSummary, setReconSummary,
    onAddComposite: compositeCmTypes?.length > 0 && !noUserProjects ? () => setCompModal(true) : undefined,
    onRunReconciliation: instances.length > 0 && !!savedProjectId && !runningRecon ? handleRunReconciliation : undefined,
    onViewOverview: instances.length > 0 && !!savedProjectId ? () => setReconModal(true) : undefined,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: "0.75rem", flexShrink: 0 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 2 }}>
            Instances {savedProjectName && <span style={{ color: "var(--color-text-secondary)", fontWeight: 400 }}>· {savedProjectName}</span>}
          </div>
          <div style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
            {instances.length} total · {hasHierarchy ? "folder assigned per instance" : "no hierarchy defined — all instances in default folder"}
          </div>
        </div>
        {savedProjectId && (
          <Btn onClick={async () => {
            try {
              const usedTypes = [...new Set(instances.map(i => i.profileId))];
              const loadedProfiles = {};
              for (const t of usedTypes) loadedProfiles[t] = await ensureLoaded(t);

              // Folder ids must be DB-resolved (`db…` prefix) — same as handleGenerate.
              const pendingFolder = hierarchy.some(f => !f.id?.startsWith("db"));
              if (pendingFolder) throw new Error("Saving hierarchy… try again in a moment.");
              const folderClientToDb = Object.fromEntries(
                hierarchy.map(f => [f.id, Number(f.id.slice(2))])
              );

              const payload = instances.map(inst => {
                const profile = loadedProfiles[inst.profileId] ?? cmtProfiles.find(p => p.id === inst.profileId);
                return {
                  cmType: inst.profileId,
                  instanceName: inst.instanceName,
                  samplingTime: inst.samplingTime,
                  hwControllerId: inst.hwControllerId ? Number(inst.hwControllerId) : null,
                  folderId: folderClientToDb[inst.folderId] ?? null,
                  enabledBlocks: profile?.enabledBlocks || [],
                };
              });
              await exportSimit(savedProjectId, payload);
            } catch (e) {
              setError(e.message);
            }
          }} disabled={!instances.length}
            style={{ background: "var(--sx-orange-fill)", color: "var(--sx-on-color)", border: "none", fontWeight: 500 }}>
            <i className="ti ti-file-spreadsheet" /> SIMIT Export
          </Btn>
        )}
        <Btn primary onClick={onGenerate}
            disabled={!instances.length || !!loading || generating || noUserProjects
              || instances.some(i => !i.userProject) || folderMissing || controllerMissing}>
          <i className="ti ti-code" /> {generating ? "Generating…" : (loading || "Generate XML")}
        </Btn>
      </div>

      {compModal && (
        <CompositeInstanceModal
          compositeCmTypes={compositeCmTypes}
          folderOptions={folderOptions}
          userProjects={userProjects}
          getCompositeCmType={getCompositeCmType}
          onConfirm={async (args) => { setCompModal(false); await addCompositeInstances(args); }}
          onCancel={() => setCompModal(false)} />
      )}

      {reconModal && (
        <ReconciliationOverviewModal
          projectId={savedProjectId}
          instances={reconInstances}
          onClose={() => setReconModal(false)}
          onDataUpdate={loadReconData}
        />
      )}

      {controllerMissing && (
        <div style={{ background: "var(--sx-red-bg)", border: "1px solid var(--sx-red-border)", borderRadius: "var(--border-radius-md)",
            padding: "7px 12px", marginBottom: "0.5rem", fontSize: 12, color: "var(--sx-red-strong)", flexShrink: 0 }}>
          <b>{unassignedInstances.length} instance{unassignedInstances.length === 1 ? "" : "s"} without a controller.</b>{" "}
          Assign one in the <b>Controller</b> column before generating:{" "}
          {unassignedInstances.slice(0, 8).join(", ")}
          {unassignedInstances.length > 8 && ` … and ${unassignedInstances.length - 8} more`}
        </div>
      )}

      {noUserProjects && (
        <div style={{ background: "var(--sx-yellow-bg)", border: "1px solid var(--sx-yellow)", borderRadius: "var(--border-radius-md)",
            padding: "7px 12px", marginBottom: "0.5rem", fontSize: 12, color: "var(--sx-orange-strong)", flexShrink: 0 }}>
          Define at least one user project on the Projects step before adding instances.
        </div>
      )}

      {orphanNames.length > 0 && (
        <div style={{ background: "var(--sx-yellow-bg)", border: "1px solid var(--sx-yellow)", borderRadius: "var(--border-radius-md)",
            padding: "7px 12px", marginBottom: "0.5rem", fontSize: 12, color: "var(--sx-orange-strong)", flexShrink: 0,
            display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ flex: 1 }}>
            <b>{orphanNames.length} instance{orphanNames.length === 1 ? "" : "s"} in the database {orphanNames.length === 1 ? "is" : "are"} not shown in this grid.</b>{" "}
            They will block the automated workflow with a duplicate-name error:{" "}
            {orphanNames.slice(0, 8).join(", ")}
            {orphanNames.length > 8 && ` … and ${orphanNames.length - 8} more`}
          </div>
          <Btn onClick={handlePurgeOrphans} disabled={purgingOrphans}>
            <i className="ti ti-trash" /> {purgingOrphans ? "Removing…" : `Remove ${orphanNames.length}`}
          </Btn>
        </div>
      )}

      {/* Sub-tab bar */}
      <div style={{ display: "flex", borderBottom: "0.5px solid var(--color-border-tertiary)",
          marginBottom: 0, flexShrink: 0, background: "var(--color-background-secondary)",
          borderRadius: "var(--border-radius-lg) var(--border-radius-lg) 0 0",
          border: "0.5px solid var(--color-border-tertiary)", borderBottomWidth: 0 }}>
        {INST_TABS.map(t => {
          const active = instTab === t.key;
          const count  = countOf(t.key);
          return (
            <button key={t.key} onClick={() => setInstTab(t.key)}
              style={{ padding: "7px 18px", border: "none", cursor: "pointer", fontSize: 12,
                background: "transparent", borderBottom: active ? `2px solid ${t.color}` : "2px solid transparent",
                fontWeight: active ? 600 : 400,
                color: active ? t.color : "var(--color-text-secondary)",
                marginBottom: -1, display: "flex", alignItems: "center", gap: 6 }}>
              {t.label}
              {!t.noCount && (
                <span style={{ fontSize: 10, padding: "1px 7px", borderRadius: 4,
                  background: active ? t.bg : "var(--color-background-secondary)",
                  color: active ? t.color : "var(--color-text-secondary)", fontWeight: 600 }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab content in a bordered box */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0,
          border: "0.5px solid var(--color-border-tertiary)",
          borderRadius: "0 0 var(--border-radius-lg) var(--border-radius-lg)" }}>
        {instTab === "__audit"
          ? <InstanceAuditLog projectId={savedProjectId} />
          : INST_TABS.map(t => instTab === t.key && (
              <InstanceTab key={t.key} libType={t.key} label={t.label} {...commonTabProps} />
            ))}
      </div>
    </div>
  );
}

// ── Unit-type role assignment (inline, per member) ────────────────────────────
// EM/EPH sub-members (those with library roles) of a unit member's composite.
// Used to decide whether a member row is expandable.
function emSubMembersOf(m, compDetails, cmtProfiles) {
  if (!m?.compositeCmId || !m.alias?.trim()) return [];
  const det = compDetails[m.compositeCmId];
  if (!det) return [];
  return (det.members || [])
    .map((cm, subIdx) => ({ cm, subIdx }))
    .filter(({ cm }) => {
      const prof = cmtProfiles.find(p => p.id === cm.cm_type_name);
      return prof && (prof.libType === "EquipmentModule" || prof.libType === "EquipmentPhase");
    });
}

// Inline role-assignment editor for ONE unit member's EM/EPH sub-members.
// Rendered inside the member's own expanded row (no separate window). Candidate
// targets span every sub-member in the unit type, filtered by role_kind
// (em→EquipmentModule, cm→ControlModule), matching the manual RolePanel.
function MemberRoleConfig({ m, memberIdx, members, compDetails, cmtProfiles, setRoleAssignment }) {
  const selSx = {
    padding: "4px 8px", border: "0.5px solid var(--color-border-secondary)",
    borderRadius: "var(--border-radius-md)", fontSize: 12, fontFamily: "var(--font-mono)",
    color: "var(--color-text-primary)",
  };

  // All sub-members across the unit type that can be assignment targets.
  const allTargets = [];
  for (const mm of members) {
    if (!mm.compositeCmId || !mm.alias?.trim()) continue;
    const det = compDetails[mm.compositeCmId];
    if (!det) continue;
    (det.members || []).forEach((cm, idx) => {
      const prof = cmtProfiles.find(p => p.id === cm.cm_type_name);
      allTargets.push({
        ref:     `${mm.alias}::${idx}`,
        libType: prof?.libType || "ControlModule",
        label:   `${mm.alias} · ${cm.cm_type_name}`,
      });
    });
  }

  const emSubs = emSubMembersOf(m, compDetails, cmtProfiles);
  if (!emSubs.length) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "6px 2px 10px 26px" }}>
      {emSubs.map(({ cm, subIdx }) => {
        const prof      = cmtProfiles.find(p => p.id === cm.cm_type_name);
        const roles     = prof?.roles;
        const selfRef   = `${m.alias}::${subIdx}`;
        const kindBadge = prof?.libType === "EquipmentPhase" ? "EPH" : "EM";
        return (
          <div key={subIdx}>
            <div style={{ fontSize: 11, fontWeight: 600, fontFamily: "var(--font-mono)", marginBottom: 5 }}>
              {cm.cm_type_name}
              <span style={{ marginLeft: 6, fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "var(--sx-petrol-bg)", color: "var(--sx-petrol-strong)" }}>{kindBadge}</span>
            </div>
            {roles == null ? (
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>Loading roles…</div>
            ) : roles.length === 0 ? (
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>No roles defined in library for this type.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {roles.map(role => {
                  const roleKind = prof?.roleKindMap?.[role] || "cm";
                  const candidates = allTargets.filter(t =>
                    t.ref !== selfRef &&
                    (roleKind === "em" ? t.libType === "EquipmentModule" : t.libType === "ControlModule")
                  );
                  const cur    = (m.roleAssignments || []).find(r => (r.sourceMemberIdx ?? 0) === subIdx && r.role === role);
                  const curRef = cur ? `${cur.targetAlias}::${cur.targetMemberIdx ?? 0}` : "";
                  return (
                    <div key={role} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div style={{ width: 150, fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--color-text-secondary)" }}>
                        {role}
                        <span style={{ marginLeft: 5, fontSize: 9, padding: "0 4px", borderRadius: 4, background: roleKind === "em" ? "var(--sx-petrol-bg)" : "var(--color-background-secondary)", color: roleKind === "em" ? "var(--sx-petrol-strong)" : "var(--color-text-secondary)" }}>
                          {roleKind === "em" ? "EM" : "CM"}
                        </span>
                      </div>
                      <select value={curRef} onChange={e => setRoleAssignment(memberIdx, subIdx, role, e.target.value)}
                        style={{ ...selSx, flex: 1, background: curRef ? "var(--color-background-primary)" : "var(--sx-yellow-bg)" }}>
                        <option value="">— unassigned —</option>
                        {candidates.map(t => <option key={t.ref} value={t.ref}>{t.label}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Compact preview of a member's role assignments, shown on the collapsed row.
function MemberRolePreview({ m, members, compDetails, cmtProfiles }) {
  const labelFor = (alias, idx) => {
    const mm = members.find(x => x.alias === alias);
    const det = mm && compDetails[mm.compositeCmId];
    const cm = det?.members?.[idx];
    return cm ? `${alias} · ${cm.cm_type_name}` : `${alias}`;
  };
  const emSubs = emSubMembersOf(m, compDetails, cmtProfiles);
  const items = [];
  let total = 0, assigned = 0;
  for (const { cm, subIdx } of emSubs) {
    const prof = cmtProfiles.find(p => p.id === cm.cm_type_name);
    for (const role of (prof?.roles || [])) {
      total++;
      const cur = (m.roleAssignments || []).find(r => (r.sourceMemberIdx ?? 0) === subIdx && r.role === role);
      if (cur) { assigned++; items.push({ role, label: labelFor(cur.targetAlias, cur.targetMemberIdx ?? 0) }); }
    }
  }
  if (total === 0) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 5, overflow: "hidden", whiteSpace: "nowrap" }}>
      {assigned === 0 ? (
        <span style={{ fontSize: 10, color: "var(--sx-orange-strong)" }}>{total} role{total > 1 ? "s" : ""} · none assigned</span>
      ) : (
        <>
          {items.map(a => (
            <span key={a.role} style={{ fontSize: 10, fontFamily: "var(--font-mono)", padding: "1px 6px", borderRadius: 4,
              background: "var(--color-background-secondary)", color: "var(--color-text-secondary)" }}>
              {a.role} → {a.label}
            </span>
          ))}
          {assigned < total && <span style={{ fontSize: 10, color: "var(--sx-orange-strong)" }}>+{total - assigned} unassigned</span>}
        </>
      )}
    </div>
  );
}

// ── Step 2: Unit Types ────────────────────────────────────────────────────────
const UNIT_TABS = [
  { key: "config",    label: "Unit Configuration" },
  { key: "instances", label: "Unit Instances" },
];

// Mirrors deriveInstanceName in backend/src/services/unitInstanceExpander.js — keep in sync.
function deriveUnitInstanceName(unitName, alias, cm, separator) {
  const sep = typeof separator === "string" ? separator : "_";
  const baseName = cm.scope === "project" ? alias : `${unitName}${sep}${alias}`;
  return cm.is_primary
    ? baseName
    : `${cm.name_prefix || ""}${baseName}${cm.name_suffix || ""}`;
}

function StepUnitTypes({
  unitTypes, unitInstances, cmtProfiles, compositeCmTypes, userProjects,
  savedProjectId, ensureLoaded, loading, setError,
  onUnitTypesChange, onUnitInstancesChange, onExpand,
  unitConnections, cmTypeVarCache, onSaveConnections, onLoadConnections,
}) {
  const [unitTab, setUnitTab]               = useState("config");
  const [selectedTypeId, setSelectedTypeId] = useState(null);
  const [editDraft, setEditDraft]           = useState(null);   // { name, description, members[] }
  const [addModal, setAddModal]             = useState(false);  // show add-unit-instance modal
  const [newUnitName, setNewUnitName]       = useState("");
  const [newUnitTypeId, setNewUnitTypeId]   = useState("");
  const [newUserProject, setNewUserProject] = useState("");
  const [newParentPath, setNewParentPath]   = useState("");
  const [busy, setBusy]                     = useState(false);
  const [toast, setToast]                   = useState("");     // success message
  const [compDetails, setCompDetails]       = useState({});     // compositeId -> { members: [...] }
  const [openMembers, setOpenMembers]       = useState({});     // member idx -> expanded bool
  const [importModalOpen, setImportModalOpen] = useState(false); // show import unit type modal
  const [spirographOpen, setSpirogramOpen]  = useState(false);   // show spirograph modal

  // Local editable copy of unit instances so typing in the grid is instant.
  // The prop is the source of truth (server state); we mirror it locally and
  // debounce persistence so each keystroke doesn't fire two network round-trips.
  const [localUnitInstances, setLocalUnitInstances] = useState(unitInstances);
  const uiSaveTimers = useRef({});   // instanceId -> debounce timeout
  useEffect(() => { setLocalUnitInstances(unitInstances); }, [unitInstances]);

  // Name separator + one naming example per unit type in use, shown on the Unit Instances tab.
  // Only the type-derived parts are fetched; the unit name is applied at render so typing stays instant.
  const [nameExamples, setNameExamples] = useState({});   // typeId -> { typeName, alias, cm, sep }
  const usedTypeIdsKey = [...new Set(localUnitInstances.map(u => u.unit_type_id))].join(",");
  useEffect(() => {
    if (unitTab !== "instances" || !usedTypeIdsKey || !savedProjectId) { setNameExamples({}); return; }
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(usedTypeIdsKey.split(",").map(async idStr => {
        try {
          const ut = await getUnitType(savedProjectId, Number(idStr));
          const sep = ut.name_separator ?? "_";
          for (const m of ut.members) {
            if (!m.compositeCmId) continue;
            const subs = (await getCompositeCmType(savedProjectId, m.compositeCmId)).members || [];
            const cm = subs.find(c => c.scope !== "project" && c.is_primary) || subs.find(c => c.scope !== "project");
            if (cm) return [idStr, { typeName: ut.name, alias: m.alias, cm, sep }];
          }
          return [idStr, { typeName: ut.name, alias: null, cm: null, sep }];
        } catch (_) { return [idStr, null]; }
      }));
      if (!cancelled) setNameExamples(Object.fromEntries(entries.filter(([, v]) => v)));
    })();
    return () => { cancelled = true; };
  }, [unitTab, usedTypeIdsKey, savedProjectId, unitTypes]);

  function editSeparator(typeId, value) {
    const sep = value.replace(/[\s/\\]/g, "");
    setNameExamples(prev => prev[typeId] ? { ...prev, [typeId]: { ...prev[typeId], sep } } : prev);
  }

  async function saveSeparator(typeId) {
    const ex = nameExamples[typeId];
    if (!ex) return;
    try {
      await updateUnitTypeNameSeparator(savedProjectId, typeId, ex.sep);
      await onUnitTypesChange();
    } catch (e) { setError(e.message); }
  }

  // When the global composite list changes (e.g. a composite was deleted), clear any
  // stale compositeCmId values from the open draft so the dropdown shows "— pick composite —"
  // instead of a phantom entry that no longer exists.
  useEffect(() => {
    if (!editDraft) return;
    const validIds = new Set((compositeCmTypes || []).map(c => c.id));
    const hasStale = editDraft.members.some(m => m.compositeCmId != null && !validIds.has(m.compositeCmId));
    if (!hasStale) return;
    setEditDraft(d => ({
      ...d,
      members: d.members.map(m =>
        m.compositeCmId != null && !validIds.has(m.compositeCmId)
          ? { ...m, compositeCmId: null, roleAssignments: [] }
          : m
      ),
    }));
  }, [compositeCmTypes]);

  // Auto-select first unit type when unitTypes changes
  useEffect(() => {
    if (unitTypes.length > 0 && !selectedTypeId) {
      selectType(unitTypes[0].id);
    }
  }, [unitTypes]);

  // Load a composite's sub-members into compDetails, and ensure roles are loaded
  // for any EM/EPH sub-members so the role-assignment editor can render them.
  async function loadCompositeMeta(compositeId) {
    if (!compositeId) return;
    try {
      const detail = await getCompositeCmType(savedProjectId, compositeId);
      setCompDetails(prev => ({ ...prev, [compositeId]: detail }));
      for (const cm of (detail.members || [])) {
        const prof = cmtProfiles.find(p => p.id === cm.cm_type_name);
        if (prof && (prof.libType === "EquipmentModule" || prof.libType === "EquipmentPhase")) {
          ensureLoaded?.(cm.cm_type_name);
        }
      }
    } catch (_) { /* ignore — UI degrades to no roles */ }
  }

  async function selectType(id) {
    setSelectedTypeId(id);
    try {
      const detail = await getUnitType(savedProjectId, id);
      setEditDraft({
        name:        detail.name,
        description: detail.description || "",
        members:     detail.members.map(m => ({
          alias:           m.alias,
          cmTypeName:      m.cmTypeName || '',
          compositeCmId:   m.compositeCmId || null,
          roleAssignments: (m.roleAssignments || []).map(r => ({
            sourceMemberIdx: r.sourceMemberIdx ?? 0,
            role:            r.role,
            targetAlias:     r.targetAlias ?? r.assignedAlias ?? "",
            targetMemberIdx: r.targetMemberIdx ?? 0,
          })),
        })),
      });
      // Load connections and variables for the unit type
      // This ensures connections are always fresh when selecting a unit type
      await onLoadConnections(id);
      // Preload composite metadata for all members so role editors render immediately.
      const ids = [...new Set(detail.members.map(m => m.compositeCmId).filter(Boolean))];
      for (const cid of ids) loadCompositeMeta(cid);
    } catch (e) { setError(e.message); }
  }

  async function handleCreateType() {
    const name = `Unit Type ${unitTypes.length + 1}`;
    setBusy(true);
    try {
      const ut = await createUnitType(savedProjectId, { name, description: "" });
      await onUnitTypesChange();
      selectType(ut.id);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function handleSaveType() {
    if (!selectedTypeId || !editDraft) return;
    setBusy(true);
    try {
      await updateUnitType(savedProjectId, selectedTypeId, editDraft);
      await onUnitTypesChange();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function handleDeleteType(id) {
    if (!confirm("Delete this unit type?")) return;
    setBusy(true);
    try {
      await deleteUnitType(savedProjectId, id);
      if (selectedTypeId === id) { setSelectedTypeId(null); setEditDraft(null); }
      await onUnitTypesChange();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function addMember() {
    setEditDraft(d => ({
      ...d,
      members: [...d.members, { alias: "", compositeCmId: null, roleAssignments: [] }],
    }));
  }

  function updateMember(idx, key, val) {
    setEditDraft(d => ({
      ...d,
      members: d.members.map((m, i) => {
        if (i !== idx) return m;
        // Changing the composite invalidates this member's role assignments
        // (sub-member indices no longer line up).
        if (key === "compositeCmId") return { ...m, compositeCmId: val, roleAssignments: [] };
        return { ...m, [key]: val };
      }),
    }));
    if (key === "compositeCmId" && val) loadCompositeMeta(val);
  }

  function removeMember(idx) {
    setEditDraft(d => ({ ...d, members: d.members.filter((_, i) => i !== idx) }));
  }

  // Set (or clear) the role assignment for a given EM/EPH sub-member of a unit member.
  // targetRef is "" to clear, or "<targetAlias>::<targetMemberIdx>".
  function setRoleAssignment(memberIdx, sourceMemberIdx, role, targetRef) {
    setEditDraft(d => ({
      ...d,
      members: d.members.map((m, i) => {
        if (i !== memberIdx) return m;
        const rest = (m.roleAssignments || []).filter(
          r => !((r.sourceMemberIdx ?? 0) === sourceMemberIdx && r.role === role)
        );
        if (!targetRef) return { ...m, roleAssignments: rest };
        const [targetAlias, tIdx] = targetRef.split("::");
        return {
          ...m,
          roleAssignments: [...rest, {
            sourceMemberIdx,
            role,
            targetAlias,
            targetMemberIdx: parseInt(tIdx, 10) || 0,
          }],
        };
      }),
    }));
  }

  // Ensure roles are loaded for a given CM type name

  async function handleAddUnitInstance() {
    if (!newUnitName.trim() || !newUnitTypeId) return;
    setBusy(true);
    try {
      await addUnitInstance(savedProjectId, {
        unit_type_id: parseInt(newUnitTypeId),
        unit_name:    newUnitName.trim(),
        user_project: newUserProject,
        parent_path:  newParentPath.trim(),
      });
      setAddModal(false); setNewUnitName(""); setNewUnitTypeId(""); setNewUserProject(""); setNewParentPath("");
      await onUnitInstancesChange();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function handleUpdateUnitInstance(id, field, value) {
    // 1. Update local state immediately so the input reflects the keystroke
    //    with zero latency (no waiting on the network).
    setLocalUnitInstances(prev => prev.map(u => u.id === id ? { ...u, [field]: value } : u));

    // 2. Debounce the server write. Only the latest value per instance is sent,
    //    ~500ms after the user stops typing — avoiding a round-trip per keystroke.
    if (uiSaveTimers.current[id]) clearTimeout(uiSaveTimers.current[id]);
    uiSaveTimers.current[id] = setTimeout(() => {
      delete uiSaveTimers.current[id];
      // Read the freshest local row (covers the case where several fields were
      // edited during the debounce window) so no field is reverted to a stale value.
      setLocalUnitInstances(cur => {
        const ui = cur.find(u => u.id === id);
        if (ui) {
          updateUnitInstance(savedProjectId, id, {
            unit_name:    ui.unit_name,
            user_project: ui.user_project || '',
            parent_path:  ui.parent_path  || '',
          })
            .then(() => onUnitInstancesChange())
            .catch(e => setError(e.message));
        }
        return cur;   // no state change — we only read the latest snapshot
      });
    }, 500);
  }

  async function handleDeleteUnitInstance(id) {
    setBusy(true);
    try {
      await deleteUnitInstance(savedProjectId, id);
      await onUnitInstancesChange();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  }

  // Ensure connections are loaded when a unit type is selected
  // Use a ref to track which type's connections we've loaded to avoid redundant calls
  const loadedConnectionsRef = useRef(new Set());
  useEffect(() => {
    if (selectedTypeId && !loadedConnectionsRef.current.has(selectedTypeId)) {
      loadedConnectionsRef.current.add(selectedTypeId);
      onLoadConnections(selectedTypeId).catch(() => {
        // If loading fails, remove from cache so we can retry next time
        loadedConnectionsRef.current.delete(selectedTypeId);
      });
    }
  }, [selectedTypeId]);

  const colLeft  = { width: 220, minWidth: 180, borderRight: "0.5px solid var(--color-border-tertiary)", display: "flex", flexDirection: "column" };
  const colRight = { flex: 1, overflowY: "auto", padding: "12px 16px", display: "flex", flexDirection: "column", gap: 12 };
  const inputSx  = { padding: "4px 8px", border: "0.5px solid var(--color-border-secondary)", borderRadius: "var(--border-radius-md)", fontSize: 12, fontFamily: "var(--font-mono)", background: "var(--color-background-primary)", color: "var(--color-text-primary)", width: "100%" };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>

      {/* ── Tab bar ── */}
      <div style={{ display: "flex", borderBottom: "0.5px solid var(--color-border-tertiary)", marginBottom: 0 }}>
        {UNIT_TABS.map(t => {
          const active = unitTab === t.key;
          return (
            <button key={t.key} onClick={() => setUnitTab(t.key)}
              style={{ padding: "7px 18px", border: "none", background: "transparent",
                cursor: "pointer", fontSize: '1rem', fontWeight: active ? 600 : 400,
                color: active ? "var(--color-text-primary)" : "var(--color-text-secondary)",
                borderBottom: active ? "2px solid var(--color-text-primary)" : "2px solid transparent",
                marginBottom: -1 }}>
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ── Unit Configuration Tab ── */}
      {unitTab === "config" && (
      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>

        {/* Left: type list */}
        <div style={colLeft}>
          <div style={{ padding: "8px 10px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
            <span style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--color-text-secondary)" }}>Unit Types</span>
            <div style={{ display: "flex", gap: 4 }}>
              <Btn onClick={() => setImportModalOpen(true)} disabled={busy} title="Import from PCS7"><i className="ti ti-upload" /></Btn>
              <Btn onClick={handleCreateType} disabled={busy}><i className="ti ti-plus" /></Btn>
            </div>
          </div>
          <div style={{ overflowY: "auto", flex: 1 }}>
            {unitTypes.length === 0 && (
              <div style={{ padding: "12px 10px", fontSize: 12, color: "var(--color-text-secondary)" }}>No unit types yet.</div>
            )}
            {unitTypes.map(ut => (
              <div key={ut.id} onClick={() => selectType(ut.id)}
                className={`sx-list-row ${selectedTypeId === ut.id ? "active" : ""}`}>
                <div className="sx-list-row-text" title={ut.name}>
                  <div className="sx-list-row-title">{ut.name}</div>
                  <div className="sx-list-row-sub">{ut.member_count} member{ut.member_count !== 1 ? "s" : ""}</div>
                </div>
                {selectedTypeId === ut.id && (
                  <button onClick={e => { e.stopPropagation(); handleDeleteType(ut.id); }}
                    className="sx-list-row-icon" title="Delete unit type">
                    <i className="ti ti-trash" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Right: type editor */}
        <div style={colRight}>
          {!editDraft ? (
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 20 }}>Select a unit type or create a new one.</div>
          ) : (
            <>
              {/* Name + description */}
              <div style={{ display: "flex", gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Name</div>
                  <input value={editDraft.name} onChange={e => setEditDraft(d => ({ ...d, name: e.target.value }))} style={inputSx} />
                </div>
                <div style={{ flex: 2 }}>
                  <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Description</div>
                  <input value={editDraft.description} onChange={e => setEditDraft(d => ({ ...d, description: e.target.value }))} style={inputSx} />
                </div>
              </div>

              {/* Members table — composite CM types only; folder path comes from the composite definition */}
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--color-text-secondary)", marginBottom: 6 }}>Members</div>
                {(compositeCmTypes || []).length === 0 && (
                  <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 6 }}>
                    No composite CM types defined yet — create them in Library → Composite CM Types first.
                  </div>
                )}
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: "var(--color-background-secondary)" }}>
                      {["", "Alias", "Composite CM Type", ""].map((h, hi) => (
                        <th key={hi} style={{ textAlign: "left", padding: "4px 8px", fontWeight: 500, fontSize: 11, color: "var(--color-text-secondary)", borderBottom: "0.5px solid var(--color-border-secondary)" }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {editDraft.members.map((m, idx) => {
                      const selComp   = (compositeCmTypes || []).find(c => c.id === m.compositeCmId);
                      const hasRoles  = emSubMembersOf(m, compDetails, cmtProfiles).length > 0;
                      const isOpen    = hasRoles && !!openMembers[idx];
                      return (
                        <React.Fragment key={idx}>
                        <tr style={{ borderBottom: isOpen ? "none" : "0.5px solid var(--color-border-tertiary)" }}>
                          <td style={{ padding: "3px 4px", width: 22, textAlign: "center" }}>
                            {hasRoles && (
                              <button onClick={() => setOpenMembers(o => ({ ...o, [idx]: !o[idx] }))}
                                title="Role assignments"
                                style={{ background: "none", border: "none", cursor: "pointer", color: "var(--color-text-secondary)", padding: 0 }}>
                                <i className={`ti ti-chevron-${isOpen ? "down" : "right"}`} style={{ fontSize: 14 }} />
                              </button>
                            )}
                          </td>
                          <td style={{ padding: "3px 4px" }}>
                            <input value={m.alias} onChange={e => updateMember(idx, "alias", e.target.value)}
                              style={{ ...inputSx, width: 90 }} placeholder="e.g. AO1" />
                          </td>
                          <td style={{ padding: "3px 4px" }}>
                            <select value={m.compositeCmId || ""}
                              onChange={e => updateMember(idx, "compositeCmId", e.target.value ? parseInt(e.target.value) : null)}
                              style={inputSx}>
                              <option value="">— pick composite —</option>
                              {(compositeCmTypes || []).map(c => (
                                <option key={c.id} value={c.id}>{c.name} ({c.member_count} types)</option>
                              ))}
                            </select>
                            {selComp && !isOpen && (
                              hasRoles ? (
                                <div style={{ marginTop: 2 }}>
                                  <MemberRolePreview m={m} members={editDraft.members} compDetails={compDetails} cmtProfiles={cmtProfiles} />
                                </div>
                              ) : (
                                <div style={{ fontSize: 10, color: "var(--sx-petrol)", marginTop: 1 }}>
                                  Folder paths from composite definition
                                </div>
                              )
                            )}
                          </td>
                          <td style={{ padding: "3px 4px", textAlign: "center" }}>
                            <button onClick={() => removeMember(idx)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--color-text-secondary)" }}>
                              <i className="ti ti-x" />
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr style={{ borderBottom: "0.5px solid var(--color-border-tertiary)", background: "var(--color-background-secondary)" }}>
                            <td colSpan={4} style={{ padding: "2px 8px 6px 8px" }}>
                              <MemberRoleConfig
                                m={m} memberIdx={idx} members={editDraft.members}
                                compDetails={compDetails} cmtProfiles={cmtProfiles}
                                setRoleAssignment={setRoleAssignment} />
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
                <Btn onClick={addMember} style={{ marginTop: 6 }}><i className="ti ti-plus" /> Add Member</Btn>
              </div>

              <div style={{ marginTop: '1.5rem', borderTop: '1px solid var(--color-border-secondary)', paddingTop: '1.5rem' }}>
                <UnitConnectionsEditor
                  unitType={{ name: editDraft.name, members: editDraft.members }}
                  compositeCmTypes={compositeCmTypes}
                  connections={unitConnections[selectedTypeId] || []}
                  cmTypeVars={cmTypeVarCache}
                  onSave={(connections) => onSaveConnections(selectedTypeId, connections)}
                  onCancel={() => {}}
                  loading={loading}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: '1.5rem', gap: '0.75rem' }}>
                <Btn onClick={() => setSpirogramOpen(true)} disabled={busy || editDraft.members.length === 0}>
                  <i className="ti ti-geometry" /> View Spirograph
                </Btn>
                <Btn primary onClick={handleSaveType} disabled={busy || !editDraft.name.trim()}>
                  <i className="ti ti-device-floppy" /> Save Unit Type
                </Btn>
              </div>
            </>
          )}
        </div>
      </div>
      )}

      {/* ── Unit Instances Tab ── */}
      {unitTab === "instances" && (
      <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "8px 12px", borderBottom: "0.5px solid var(--color-border-tertiary)", display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--color-text-secondary)", flex: 1 }}>
            Unit Instances — {savedProjectId ? "" : "(save a project first)"}
          </span>
          <Btn onClick={() => { setNewUnitName(""); setNewUnitTypeId(unitTypes[0]?.id || ""); setNewUserProject(""); setNewParentPath(""); setAddModal(true); }}
            disabled={!savedProjectId || busy}>
            <i className="ti ti-plus" /> Add Unit Instance
          </Btn>
          {/* onExpand reports its own created/updated/skipped counts via toast. */}
          <Btn primary onClick={onExpand}
            disabled={!savedProjectId || busy || unitInstances.length === 0}>
            <i className="ti ti-player-play" /> Generate Instances
          </Btn>
        </div>

        {Object.entries(nameExamples).map(([typeId, ex]) => {
          const firstUi = localUnitInstances.find(u => String(u.unit_type_id) === typeId);
          if (!firstUi) return null;
          return (
            <div key={typeId} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 12px", fontSize: 11, color: "var(--color-text-secondary)", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
              <span>{ex.typeName} — name separator</span>
              <input value={ex.sep} maxLength={4}
                onChange={e => editSeparator(typeId, e.target.value)}
                onBlur={() => saveSeparator(typeId)}
                onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
                placeholder="none"
                title="Inserted between the unit name and the member alias. Applied on the next Generate Instances."
                style={{ ...inputSx, width: 50, fontFamily: "var(--font-mono)", textAlign: "center" }} />
              {ex.cm && (
                <span>
                  Example:{" "}
                  <span style={{ fontFamily: "var(--font-mono)", color: "var(--color-text-primary)" }}>
                    {deriveUnitInstanceName(firstUi.unit_name, ex.alias, ex.cm, ex.sep)}
                  </span>
                </span>
              )}
            </div>
          );
        })}

        <div style={{ overflowY: "auto", flex: 1 }}>
          {localUnitInstances.length === 0 ? (
            <div style={{ padding: "12px", fontSize: 12, color: "var(--color-text-secondary)" }}>
              No unit instances yet. Add instances then click Generate Instances.
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ background: "var(--color-background-secondary)" }}>
                  {["Unit Name", "Unit Type", "Parent Path (e.g. rIX/DE1)", "User Project", ""].map(h => (
                    <th key={h} style={{ textAlign: "left", padding: "5px 10px", fontWeight: 500, fontSize: 11, color: "var(--color-text-secondary)", borderBottom: "0.5px solid var(--color-border-secondary)" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {localUnitInstances.map(ui => (
                  <tr key={ui.id} style={{ borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                    <td style={{ padding: "4px 6px" }}>
                      <input value={ui.unit_name} onChange={e => handleUpdateUnitInstance(ui.id, 'unit_name', e.target.value)}
                        style={{ ...inputSx, width: 90 }} />
                    </td>
                    <td style={{ padding: "4px 6px", color: "var(--color-text-secondary)", fontSize: 11 }}>{ui.unit_type_name}</td>
                    <td style={{ padding: "4px 6px" }}>
                      <input value={ui.parent_path || ""} onChange={e => handleUpdateUnitInstance(ui.id, 'parent_path', e.target.value)}
                        placeholder="rIX/DE1" style={{ ...inputSx, width: 130 }} />
                    </td>
                    <td style={{ padding: "4px 6px" }}>
                      <select value={ui.user_project || ""} onChange={e => handleUpdateUnitInstance(ui.id, 'user_project', e.target.value)}
                        style={{ ...inputSx, width: 110 }}>
                        <option value="">— none —</option>
                        {userProjects.map(up => <option key={up} value={up}>{up}</option>)}
                      </select>
                    </td>
                    <td style={{ padding: "4px 6px", textAlign: "right" }}>
                      <button onClick={() => handleDeleteUnitInstance(ui.id)} disabled={busy}
                        style={{ background: "none", border: "none", cursor: "pointer", color: "var(--color-text-secondary)", fontSize: 14 }}>
                        <i className="ti ti-trash" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: "var(--sx-green-fill)", color: "var(--sx-on-color)",
            padding: "10px 20px", borderRadius: "var(--border-radius-md)", fontSize: 13, fontWeight: 500,
            boxShadow: "0 4px 12px rgba(0, 0, 40, 0.25)", zIndex: 1000 }}>
          <i className="ti ti-circle-check" style={{ marginRight: 6 }} />{toast}
        </div>
      )}

      {/* Add unit instance modal */}
      {addModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 40, 0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999 }}>
          <div style={{ background: "var(--color-background-primary)", borderRadius: "var(--border-radius-lg)", padding: 20, width: 380, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Add Unit Instance</div>
            <div>
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Unit Type</div>
              <select value={newUnitTypeId} onChange={e => setNewUnitTypeId(e.target.value)} style={inputSx}>
                <option value="">— select —</option>
                {unitTypes.map(ut => <option key={ut.id} value={ut.id}>{ut.name}</option>)}
              </select>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Unit Name (e.g. U010)</div>
              <input value={newUnitName} onChange={e => setNewUnitName(e.target.value)} style={inputSx} placeholder="U010" />
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>Parent Path (e.g. rIX/DE1)</div>
              <input value={newParentPath} onChange={e => setNewParentPath(e.target.value)} style={inputSx} placeholder="rIX/DE1" />
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 3 }}>User Project</div>
              <select value={newUserProject} onChange={e => setNewUserProject(e.target.value)} style={inputSx}>
                <option value="">— none —</option>
                {userProjects.map(up => <option key={up} value={up}>{up}</option>)}
              </select>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <Btn onClick={() => setAddModal(false)}>Cancel</Btn>
              <Btn primary onClick={handleAddUnitInstance} disabled={busy || !newUnitName.trim() || !newUnitTypeId}>Add</Btn>
            </div>
          </div>
        </div>
      )}

      {/* Import Unit Type Modal */}
      <UnitTypeImportModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        compositeCmTypes={compositeCmTypes}
        projectId={savedProjectId}
        onImportSuccess={(result) => {
          setImportModalOpen(false);
          setToast(`Unit type "${result.unitName}" imported successfully!`);
          onUnitTypesChange();
        }}
      />

      {/* Spirograph Modal — full screen */}
      {spirographOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--color-background-primary)", display: "flex", flexDirection: "column", zIndex: 1000 }}>
          <UnitTypeSpirograph
            unitTypeName={editDraft?.name || "Unit Type"}
            members={editDraft?.members || []}
            compositeCmTypes={compositeCmTypes}
            compDetails={compDetails}
            cmtProfiles={cmtProfiles}
            unitLevelConnections={unitConnections[selectedTypeId] || []}
            onClose={() => setSpirogramOpen(false)}
          />
        </div>
      )}
    </div>
  );
}

// ── Step 5: Output ───────────────────────────────────────────────────────────
function StepOutput({ result, onBack }) {
  const outputs = result.outputs || [];
  const [openIdx, setOpenIdx] = useState(outputs.length === 1 ? 0 : -1);

  function downloadOne(out) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([out.xml], { type: "application/xml" }));
    a.download = `${out.userProject}.xml`;
    a.click();
  }
  function downloadAll() { outputs.forEach(downloadOne); }

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: "1rem" }}>
        <Btn onClick={onBack}><i className="ti ti-arrow-left" /> Back</Btn>
        <span style={{ flex: 1, fontSize: '1rem', fontWeight: 600 }}>
          {outputs.length} XML file{outputs.length === 1 ? "" : "s"} generated
        </span>
        {outputs.length > 1 && (
          <Btn primary onClick={downloadAll}><i className="ti ti-download" /> Download all</Btn>
        )}
      </div>

      <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: "var(--border-radius-lg)", overflow: "hidden" }}>
        {outputs.map((out, idx) => (
          <OutputRow key={out.userProject} out={out}
            open={openIdx === idx} onToggle={() => setOpenIdx(openIdx === idx ? -1 : idx)}
            onDownload={() => downloadOne(out)}
            isLast={idx === outputs.length - 1} />
        ))}
      </div>
    </div>
  );
}

function OutputRow({ out, open, onToggle, onDownload, isLast }) {
  const [copied, setCopied] = useState(false);
  const { userProject, xml, stats } = out;
  const lines = xml.split(/\r?\n/);

  function copy() {
    navigator.clipboard.writeText(xml).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  }

  return (
    <div style={{ borderBottom: isLast ? "none" : "0.5px solid var(--color-border-tertiary)" }}>
      <div onClick={onToggle}
        style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", cursor: "pointer",
          background: open ? "var(--color-background-secondary)" : "transparent" }}>
        <i className={`ti ti-chevron-${open ? "down" : "right"}`} style={{ fontSize: 14, color: "var(--color-text-secondary)" }} />
        <span style={{ flex: 1, fontSize: 13, fontFamily: "var(--font-sans)", fontWeight: 500 }}>{userProject}.xml</span>
        <span style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
          {stats.blocks} blocks · {stats.vars} vars · {stats.msgs} msgs · {stats.sizeKb} KB
        </span>
        <Btn onClick={e => { e.stopPropagation(); copy(); }}>
          <i className="ti ti-copy" /> {copied ? "Copied!" : "Copy"}
        </Btn>
        <Btn primary onClick={e => { e.stopPropagation(); onDownload(); }}>
          <i className="ti ti-download" /> Download
        </Btn>
      </div>
      {open && (
        <pre style={{ overflowY: "auto", overflowX: "auto", maxHeight: 360, margin: 0, padding: "0.75rem 1rem",
            fontSize: 11, lineHeight: 1.6, fontFamily: "var(--font-mono)",
            color: "var(--color-text-secondary)", background: "transparent",
            borderTop: "0.5px solid var(--color-border-tertiary)" }}>
          {lines.slice(0, 150).join("\n")}
          {lines.length > 150 && `\n\n… ${(lines.length - 150).toLocaleString()} more lines`}
        </pre>
      )}
    </div>
  );
}

// ── Shared components ────────────────────────────────────────────────────────
function SLabel({ text, top }) {
  return <div style={{ fontSize: 12, color: "var(--sx-text-secondary)", fontFamily: "var(--font-sans)", fontWeight: 600,
    textTransform: "uppercase", letterSpacing: "0.14em", margin: `${top ? "1.5rem" : 0} 0 12px` }}>{text}</div>;
}

function BlockRow({ block, on, required, onToggle, onToggleConditional }) {
  const isConditional = block.isConditional;
  const [togglingConditional, setTogglingConditional] = React.useState(false);

  const handleConditionalToggle = async (e) => {
    e.stopPropagation();
    if (togglingConditional || !onToggleConditional) return;
    setTogglingConditional(true);
    try {
      await onToggleConditional(block.id, !isConditional);
    } catch (err) {
      console.error('Failed to toggle conditional:', err);
      alert(`Error: ${err.message}`);
    } finally {
      setTogglingConditional(false);
    }
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 0",
        borderBottom: isConditional ? "2px solid var(--sx-orange)" : "1px solid rgb(var(--sx-ink) / 0.08)",
        background: "var(--sx-surface)" }}>
      {!required && (
        <div className="conditional-checkbox-container" title={isConditional ? "Block is conditional (child block)" : "Mark as conditional (child block)"} style={{ flexShrink: 0 }}>
          <input
            type="checkbox"
            className="conditional-checkbox-input"
            id={`conditional-${block.id}`}
            checked={isConditional}
            onChange={handleConditionalToggle}
            disabled={togglingConditional}
          />
          <label htmlFor={`conditional-${block.id}`} className="conditional-checkbox-label">
            <div className="conditional-checkmark"></div>
          </label>
        </div>
      )}
      <div className={`toggle-container ${on && !isConditional ? "checked" : ""}`}
        style={{ opacity: required || isConditional ? 0.5 : 1, pointerEvents: required || isConditional ? "none" : "auto", flexShrink: 0, cursor: required || isConditional ? "default" : "pointer" }}
        onClick={required || isConditional ? undefined : onToggle}>
        <div className="toggle-button"></div>
      </div>
      <div style={{ flex: 1, minWidth: 0, opacity: isConditional || on ? 1 : 0.55, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ minWidth: 0 }}>
          <span style={{ fontSize: 12, fontFamily: "var(--font-sans)", fontWeight: 500,
              color: isConditional || on ? "var(--sx-text)" : "var(--color-text-secondary)" }}>{block.name}</span>
          {block.comment && <span style={{ fontSize: 11, color: "var(--sx-text-secondary)", marginLeft: 6 }}>{block.comment}</span>}
        </div>
        <span style={{ fontSize: 11, color: "var(--color-text-secondary)", whiteSpace: "nowrap", marginLeft: 12 }}>
          {block.vars?.length || 0}v
        </span>
      </div>
      <div style={{ display: "flex", gap: 6, opacity: isConditional || on ? 1 : 0.55, flexShrink: 0 }}>
        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 4,
            background: required ? "var(--sx-petrol-bg)" : "var(--sx-surface-2)",
            color: required ? "var(--sx-petrol)" : "var(--sx-text-secondary)", fontWeight: 500 }}>
          {required ? "req" : "opt"}
        </span>
        {block.msgs?.length > 0 && <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 4, background: "var(--sx-yellow-bg)", color: "var(--sx-orange-strong)", fontWeight: 500 }}>{block.msgs.length}msg</span>}
      </div>
    </div>
  );
}

function Btn({ onClick, primary, disabled, children, style }) {
  return (
    <button onClick={onClick} disabled={disabled}
      style={{ padding: "7px 18px", borderRadius: "var(--border-radius-md)",
        border: primary ? "none" : "0.5px solid var(--color-border-secondary)",
        cursor: disabled ? "not-allowed" : "pointer", fontSize: 13, fontWeight: primary ? 500 : 400,
        background: primary ? "var(--color-accent)" : "transparent",
        color: primary ? "white" : "var(--color-text-primary)",
        opacity: disabled ? 0.5 : 1, display: "flex", alignItems: "center", gap: 6,
        transition: "all 0.2s ease",
        ...style }}>
      {children}
    </button>
  );
}

