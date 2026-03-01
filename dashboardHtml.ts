/**
 * Heartbeat Orchestrator webview dashboard
 *
 * Message protocol:
 *   Receives: state | modeChange | beatStart | nextBeat | toast |
 *             focusChange | agentsUpdate | refresh
 *   Sends:    setMode | triggerBeat | setFocus | addTask | updateTask |
 *             deleteTask | clearDone | markAgentComplete | cancelAgent |
 *             spawnParallelAgents | spawnAgent | openSettings | clearCompletedFleet
 */

export function buildHtml(): string {
  return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Heartbeat Fleet Control</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
/* ─── DESIGN TOKENS ──────────────────────────────────────────────────────── */
:root{
  --b0:#000;--b1:#080c10;--b2:#0d1520;--b3:#111d2a;--b4:#172333;
  --wire:#1e2e40;--wire2:#2a3e52;--wire3:#3a5268;
  --fog:#4a6a80;--muted:#6a8a9f;--text:#9dbfd8;--bright:#d0eaff;--white:#e8f4ff;
  --a:#c88820;--a2:#e8a828;--a3:#ffc840;--alo:rgba(200,136,32,.1);--alo2:rgba(200,136,32,.18);
  --blue:#2e80e8;--blue2:#4898f0;--blo:rgba(46,128,232,.14);
  --green:#18c878;--glo:rgba(24,200,120,.12);
  --red:#e03048;--rlo:rgba(224,48,72,.12);
  --orange:#e07020;--olo:rgba(224,112,32,.14);
  --violet:#8040d8;--vlo:rgba(128,64,216,.14);--violet2:#a060f0;
  --teal:#00c8a0;--tlo:rgba(0,200,160,.12);
  --r:4px;--r2:7px;--r3:11px;
  --font:'IBM Plex Mono','JetBrains Mono','Cascadia Code',monospace;
}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:var(--b0);color:var(--text);font-family:var(--font);font-size:11.5px;-webkit-font-smoothing:antialiased;overflow:hidden}
body{display:flex;flex-direction:column}
input,textarea,button,select{font-family:var(--font)}
::-webkit-scrollbar{width:3px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:var(--wire2);border-radius:3px}
::-webkit-scrollbar-thumb:hover{background:var(--wire3)}
button{cursor:pointer}

/* ─── HEADER ─────────────────────────────────────────────────────────────── */
.hdr{display:flex;align-items:center;gap:8px;padding:6px 10px;background:var(--b1);border-bottom:1px solid var(--wire);flex-shrink:0}
.beat-wrap{position:relative;width:28px;height:28px;cursor:pointer;flex-shrink:0;will-change:transform;transform:translateZ(0);transition:transform .1s}
.beat-wrap:hover{transform:scale(1.12) translateZ(0)}
.beat-wrap:active{transform:scale(.93) translateZ(0)}
.beat-svg{width:28px;height:28px;transform:rotate(-90deg);overflow:visible}
.ring-bg{fill:none;stroke:var(--wire2);stroke-width:2}
.ring-prog{fill:none;stroke:var(--a2);stroke-width:2;stroke-linecap:round;stroke-dasharray:75.4;stroke-dashoffset:75.4;will-change:stroke-dashoffset;transition:stroke .3s}
.ring-prog.agents{stroke:var(--teal)}
.ring-lbl{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:7.5px;font-weight:700;color:var(--a2);pointer-events:none;letter-spacing:-.02em}
.ring-lbl.agents{color:var(--teal)}
.pulse-wrap{position:relative;width:18px;height:18px;flex-shrink:0}
.pulse-ring{position:absolute;inset:0;border-radius:50%;border:1.5px solid var(--a);will-change:transform,opacity;transform:translateZ(0)}
.pulse-ring:nth-child(1){animation:pRing 2.4s ease-out infinite}
.pulse-ring:nth-child(2){animation:pRing 2.4s .5s ease-out infinite;opacity:.5}
.pulse-dot{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:4px;height:4px;border-radius:50%;background:var(--a);box-shadow:0 0 5px var(--a)}
@keyframes pRing{0%{transform:scale(.2) translateZ(0);opacity:1}70%{transform:scale(1.2) translateZ(0);opacity:0}100%{transform:scale(1.2) translateZ(0);opacity:0}}
.hdr-title{font-size:11px;font-weight:700;color:var(--a3);letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
.hdr-v{font-size:8px;color:var(--fog);align-self:flex-end;margin-bottom:1px}
.mode-grp{display:flex;gap:2px;margin-left:auto}
.mbtn{padding:3px 8px;border-radius:var(--r2);border:1px solid var(--wire2);background:transparent;color:var(--fog);font-size:9.5px;font-weight:600;transition:border-color .1s,color .1s,background .1s;will-change:transform;transform:translateZ(0);white-space:nowrap}
.mbtn:hover{color:var(--text);border-color:var(--wire3);background:var(--b2)}
.mbtn:active{transform:scale(.94) translateZ(0)}
.mbtn.active.m-auto{background:var(--alo2);border-color:var(--a);color:var(--a3)}
.mbtn.active.m-comp{background:var(--vlo);border-color:var(--violet);color:var(--violet2)}
.mbtn.active.m-pause{background:var(--b3);border-color:var(--wire2);color:var(--muted)}
.cog-btn{padding:3px 6px;border-radius:var(--r);border:1px solid var(--wire);background:transparent;color:var(--fog);font-size:13px;transition:color .1s,border-color .1s}
.cog-btn:hover{color:var(--text);border-color:var(--wire3)}

/* ─── DIRECTIVE BAR ──────────────────────────────────────────────────────── */
.dir-bar{display:flex;align-items:center;gap:10px;padding:7px 12px;border-bottom:1px solid var(--wire);border-left:3px solid var(--a);background:linear-gradient(90deg,var(--alo) 0%,transparent 55%);flex-shrink:0;min-height:34px;transition:border-left-color .3s,background .3s}
.dir-bar.urg-critical{border-left-color:var(--red);background:linear-gradient(90deg,var(--rlo) 0%,transparent 55%);animation:critFlash 1.1s ease infinite}
.dir-bar.urg-high{border-left-color:var(--orange);background:linear-gradient(90deg,var(--olo) 0%,transparent 55%)}
.dir-bar.urg-medium{border-left-color:var(--a)}
.dir-bar.urg-low{border-left-color:var(--fog);background:transparent}
@keyframes critFlash{50%{border-left-color:rgba(224,48,72,.3)}}
.dir-label{font-size:8.5px;font-weight:700;text-transform:uppercase;letter-spacing:.12em;color:var(--a);flex-shrink:0}
.dir-text{flex:1;color:var(--white);font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dir-urg{font-size:8px;padding:1px 6px;border-radius:8px;flex-shrink:0;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.dir-urg.urg-low{background:var(--b3);color:var(--fog)}
.dir-urg.urg-medium{background:var(--alo);color:var(--a2);border:1px solid rgba(200,136,32,.3)}
.dir-urg.urg-high{background:var(--olo);color:var(--orange);border:1px solid rgba(224,112,32,.3)}
.dir-urg.urg-critical{background:var(--rlo);color:var(--red);border:1px solid rgba(224,48,72,.4)}

/* ─── STATS ──────────────────────────────────────────────────────────────── */
.stats-strip{display:flex;border-bottom:1px solid var(--wire);flex-shrink:0;background:var(--b1)}
.stat{flex:1;padding:5px 8px;border-right:1px solid var(--wire);display:flex;flex-direction:column;gap:1px}
.stat:last-child{border-right:none}
.stat-n{font-size:14px;font-weight:700;color:var(--white);line-height:1}
.stat-n.amber{color:var(--a3)}
.stat-n.teal{color:var(--teal)}
.stat-l{font-size:7.5px;text-transform:uppercase;letter-spacing:.09em;color:var(--fog)}

/* ─── MAIN SPLIT ─────────────────────────────────────────────────────────── */
.main-split{flex:1;display:flex;min-height:0;overflow:hidden}
.col-fleet{flex:1.1;display:flex;flex-direction:column;border-right:1px solid var(--wire);overflow:hidden;min-width:0}
.col-tasks{flex:1;display:flex;flex-direction:column;overflow:hidden;min-width:0}

/* ─── SECTION HEADERS ────────────────────────────────────────────────────── */
.sec-hdr{display:flex;align-items:center;gap:6px;padding:5px 9px;background:var(--b1);border-bottom:1px solid var(--wire);flex-shrink:0}
.sec-title{font-size:8.5px;font-weight:700;text-transform:uppercase;letter-spacing:.11em;color:var(--muted)}
.sec-badge{font-size:8px;padding:1px 5px;border-radius:7px;background:var(--wire);color:var(--muted);font-weight:600}
.sec-badge.live{background:var(--vlo);color:var(--violet2);border:1px solid rgba(128,64,216,.3);animation:badgePulse 2s ease infinite}
@keyframes badgePulse{50%{opacity:.5}}
.sec-actions{margin-left:auto;display:flex;gap:3px}
.btn-xs{padding:2px 7px;border-radius:var(--r);border:1px solid var(--wire2);background:transparent;color:var(--muted);font-size:9px;font-weight:600;transition:color .1s,border-color .1s,background .1s}
.btn-xs:hover{color:var(--text);border-color:var(--wire3);background:var(--b3)}
.btn-xs.danger:hover{color:var(--red);border-color:var(--red)}
.btn-xs.accent{border-color:var(--a);color:var(--a2);background:var(--alo)}
.btn-xs.accent:hover{background:var(--alo2);color:var(--a3)}

/* ─── SCROLLABLE PANES ───────────────────────────────────────────────────── */
.scroll{flex:1;overflow-y:auto;padding:5px;contain:layout style paint}

/* ─── AGENT CARDS ────────────────────────────────────────────────────────── */
.agent-card{background:var(--b2);border:1px solid var(--wire);border-radius:var(--r3);margin-bottom:5px;padding:9px 10px;will-change:transform,opacity;transform:translateZ(0);animation:slideIn .18s ease both;contain:layout style}
@keyframes slideIn{from{transform:translate3d(0,-8px,0);opacity:0}to{transform:translate3d(0,0,0);opacity:1}}
.agent-card:hover{border-color:var(--wire3);background:var(--b3)}
.agent-card.s-running{border-left:3px solid var(--teal)}
.agent-card.s-spawning{border-left:3px solid var(--violet)}
.agent-card.s-completed{border-left:3px solid var(--green);opacity:.55}
.agent-card.s-failed{border-left:3px solid var(--red);opacity:.55}
.agent-card.s-cancelled{border-left:3px solid var(--fog);opacity:.4}
.ac-row1{display:flex;align-items:center;gap:7px;margin-bottom:6px}
.ac-led{width:7px;height:7px;border-radius:50%;flex-shrink:0;will-change:transform;transform:translateZ(0)}
.ac-led.s-running{background:var(--teal);box-shadow:0 0 6px rgba(0,200,160,.7);animation:ledPulse 1.6s ease infinite}
.ac-led.s-spawning{background:var(--violet2);box-shadow:0 0 6px rgba(128,64,216,.7);animation:ledPulse 1.6s ease infinite}
.ac-led.s-completed{background:var(--green)}
.ac-led.s-failed{background:var(--red)}
.ac-led.s-cancelled,.ac-led.s-stalled,.ac-led.s-restarting,.ac-led.s-pending{background:var(--fog)}
@keyframes ledPulse{50%{transform:scale(1.4) translateZ(0)}}
.ac-title{flex:1;color:var(--white);font-size:11.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ac-elapsed{font-size:8.5px;color:var(--muted);flex-shrink:0;font-variant-numeric:tabular-nums}
.ac-status-badge{font-size:8px;padding:1px 5px;border-radius:6px;flex-shrink:0;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
.ac-status-badge.s-running{background:var(--tlo);color:var(--teal)}
.ac-status-badge.s-spawning{background:var(--vlo);color:var(--violet2)}
.ac-status-badge.s-completed{background:var(--glo);color:var(--green)}
.ac-status-badge.s-failed{background:var(--rlo);color:var(--red)}
.ac-status-badge.s-stalled{background:var(--olo);color:var(--orange)}
.ac-status-badge.s-restarting{background:var(--alo);color:var(--a2)}
.ac-status-badge.s-cancelled,.ac-status-badge.s-pending{background:var(--b4);color:var(--fog)}
.ac-prog{height:2px;background:var(--wire);border-radius:1px;margin-bottom:7px;overflow:hidden}
.ac-prog-fill{height:100%;border-radius:1px;transition:width .8s ease;will-change:width}
.ac-prog-fill.s-running{background:linear-gradient(90deg,var(--teal),var(--blue))}
.ac-prog-fill.s-completed{background:var(--green)}
.ac-prog-fill.s-failed{background:var(--red)}
.ac-prog-fill.s-stalled,.ac-prog-fill.s-restarting{background:var(--orange)}
.ac-scopes{display:flex;flex-wrap:wrap;gap:3px;margin-bottom:7px}
.scope-chip{font-size:8.5px;padding:1px 5px;border-radius:4px;background:var(--b4);border:1px solid var(--wire2);color:var(--muted);font-family:var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px}
.ac-actions{display:flex;gap:4px}
.ac-btn{flex:1;padding:4px 6px;border-radius:var(--r);border:1px solid var(--wire2);background:transparent;color:var(--muted);font-size:9px;font-weight:600;transition:all .1s}
.ac-btn:hover{color:var(--text);border-color:var(--wire3);background:var(--b4)}
.ac-btn.complete:hover{color:var(--green);border-color:var(--green);background:var(--glo)}
.ac-btn.cancel:hover{color:var(--red);border-color:var(--red);background:var(--rlo)}
.ac-btn.nudge:hover{color:var(--a2);border-color:var(--a);background:var(--alo)}
.fleet-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--fog);padding:30px;text-align:center}
.fleet-empty-icon{font-size:28px;opacity:.4}
.fleet-empty-text{font-size:10.5px;line-height:1.6}

/* ─── SPAWN FORM ─────────────────────────────────────────────────────────── */
.spawn-form{padding:7px;border-bottom:1px solid var(--wire);flex-shrink:0;display:flex;flex-direction:column;gap:5px}
.spawn-form-row{display:flex;gap:4px}
.inp{flex:1;background:var(--b3);border:1px solid var(--wire2);border-radius:var(--r);color:var(--bright);padding:5px 7px;font-family:var(--font);font-size:10.5px;outline:none;transition:border-color .1s,box-shadow .1s}
.inp::placeholder{color:var(--fog)}
.inp:focus{border-color:var(--a);box-shadow:0 0 0 2px var(--alo)}
.btn-spawn{padding:5px 11px;border-radius:var(--r);border:none;background:var(--a);color:var(--b0);font-family:var(--font);font-size:10px;font-weight:700;transition:opacity .1s,transform .1s;will-change:transform;transform:translateZ(0);white-space:nowrap}
.btn-spawn:hover{opacity:.85}
.btn-spawn:active{transform:scale(.95) translateZ(0)}

/* ─── TASK CARDS ─────────────────────────────────────────────────────────── */
.add-task-form{padding:7px;border-bottom:1px solid var(--wire);flex-shrink:0;display:flex;flex-direction:column;gap:4px}
.add-row{display:flex;gap:4px}
.add-opts{display:flex;gap:4px}
.pri-select{background:var(--b3);border:1px solid var(--wire2);color:var(--text);border-radius:var(--r);padding:4px 6px;font-family:var(--font);font-size:10px;outline:none}
.pri-select:focus{border-color:var(--a)}
.task-card{background:var(--b2);border:1px solid transparent;border-radius:var(--r2);margin-bottom:4px;will-change:transform,opacity;transform:translateZ(0);animation:slideIn .15s ease both;contain:layout style;transition:border-color .1s,background .1s;overflow:hidden}
.task-card:hover{border-color:var(--wire2);background:var(--b3)}
.task-card.focused{border-color:var(--a)!important;background:var(--alo)!important}
.task-card.s-blocked{border-left:3px solid var(--red)}
.task-card.s-done{opacity:.3}
.task-card.p-high::before{content:'';display:block;height:2px;background:var(--red);border-radius:var(--r2) var(--r2) 0 0}
.task-card.p-medium::before{content:'';display:block;height:2px;background:var(--orange);border-radius:var(--r2) var(--r2) 0 0}
.task-card.p-low::before{content:'';display:block;height:2px;background:var(--wire3);border-radius:var(--r2) var(--r2) 0 0}
.tc-header{display:flex;align-items:center;gap:5px;padding:6px 8px}
.tc-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;cursor:pointer;transition:transform .1s;will-change:transform}
.tc-dot:hover{transform:scale(1.4)}
.tc-dot.s-todo{background:var(--fog);border:1.5px solid var(--muted)}
.tc-dot.s-in-progress{background:var(--blue2);box-shadow:0 0 6px rgba(72,152,240,.6);animation:dotPulse 1.8s ease infinite}
.tc-dot.s-blocked{background:var(--red);box-shadow:0 0 5px rgba(224,48,72,.6)}
.tc-dot.s-done{background:var(--green)}
@keyframes dotPulse{50%{transform:scale(1.35)}}
.tc-title{flex:1;color:var(--white);font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:text}
.task-card.s-done .tc-title{text-decoration:line-through;color:var(--fog)}
.tc-title-edit{flex:1;background:var(--b4);border:1px solid var(--a);border-radius:var(--r);color:var(--white);padding:1px 5px;font-family:var(--font);font-size:11px;outline:none}
.tc-meta{display:flex;align-items:center;gap:5px;padding:0 8px 6px;flex-wrap:wrap}
.pri-badge{font-size:8px;padding:1px 5px;border-radius:5px;cursor:pointer;font-weight:700;text-transform:uppercase;letter-spacing:.04em;transition:opacity .1s;flex-shrink:0}
.pri-badge:hover{opacity:.7}
.pri-badge.p-high{background:var(--rlo);color:var(--red);border:1px solid rgba(224,48,72,.3)}
.pri-badge.p-medium{background:var(--olo);color:var(--orange);border:1px solid rgba(224,112,32,.3)}
.pri-badge.p-low{background:var(--b4);color:var(--fog);border:1px solid var(--wire)}
.tc-file{font-size:8.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px}
.tc-age{font-size:8.5px;color:var(--fog);margin-left:auto}
.tc-expand{width:18px;height:18px;border:none;background:transparent;color:var(--fog);font-size:10px;border-radius:var(--r);transition:color .1s,background .1s;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.tc-expand:hover{color:var(--text);background:var(--b4)}
.tc-body{padding:0 8px 8px;border-top:1px solid var(--wire);display:none;flex-direction:column;gap:6px;padding-top:8px}
.tc-body.open{display:flex}
.tc-notes-lbl{font-size:8px;text-transform:uppercase;letter-spacing:.1em;color:var(--fog);margin-bottom:2px}
.tc-notes-input{background:var(--b4);border:1px solid var(--wire);border-radius:var(--r);color:var(--text);padding:5px 7px;font-family:var(--font);font-size:10px;resize:vertical;min-height:50px;outline:none;transition:border-color .1s}
.tc-notes-input:focus{border-color:var(--a);box-shadow:0 0 0 1px var(--alo)}
.tc-agent-notes{background:var(--vlo);border:1px solid rgba(128,64,216,.25);border-radius:var(--r);padding:5px 8px;font-size:9.5px;color:var(--violet2);line-height:1.5}
.tc-agent-lbl{font-size:7.5px;text-transform:uppercase;letter-spacing:.1em;color:var(--violet);margin-bottom:2px}
.tc-actions{display:flex;gap:4px}
.tc-act-btn{flex:1;padding:4px 6px;border-radius:var(--r);border:1px solid var(--wire2);background:transparent;color:var(--muted);font-size:9px;font-weight:600;transition:all .1s}
.tc-act-btn:hover{color:var(--text);border-color:var(--wire3);background:var(--b4)}
.tc-act-btn.focus-btn.active{color:var(--a2);border-color:var(--a);background:var(--alo)}
.tc-act-btn.spawn-btn:hover{color:var(--blue2);border-color:var(--blue);background:var(--blo)}
.tc-act-btn.delete-btn:hover{color:var(--red);border-color:var(--red);background:var(--rlo)}

/* ─── FILTER BAR ─────────────────────────────────────────────────────────── */
.filter-bar{display:flex;gap:2px;padding:5px;border-bottom:1px solid var(--wire);flex-shrink:0}
.fbtn{padding:3px 8px;border-radius:var(--r);border:1px solid transparent;background:transparent;color:var(--fog);font-size:9px;font-weight:600;transition:all .1s}
.fbtn:hover{color:var(--text);background:var(--b3)}
.fbtn.active{background:var(--b4);border-color:var(--wire2);color:var(--text)}
.filter-search{flex:1;background:var(--b3);border:1px solid var(--wire);border-radius:var(--r);color:var(--text);padding:3px 6px;font-family:var(--font);font-size:10px;outline:none;transition:border-color .1s}
.filter-search:focus{border-color:var(--a)}
.filter-search::placeholder{color:var(--fog)}

/* ─── BOTTOM DRAWER ──────────────────────────────────────────────────────── */
.drawer{border-top:1px solid var(--wire);background:var(--b1);display:flex;flex-direction:column;flex-shrink:0;transition:height .2s ease;height:32px;overflow:hidden}
.drawer.open{height:220px}
.drawer-tabs{display:flex;border-bottom:1px solid var(--wire);flex-shrink:0;height:32px}
.dtab{padding:0 12px;border:none;background:transparent;color:var(--fog);font-size:9.5px;font-weight:600;border-bottom:2px solid transparent;height:100%;transition:color .1s,border-color .1s;white-space:nowrap;display:flex;align-items:center;gap:4px}
.dtab:hover{color:var(--text)}
.dtab.active{color:var(--a2);border-bottom-color:var(--a)}
.dtab .dbadge{font-size:8px;padding:1px 4px;border-radius:5px;background:var(--wire2);color:var(--fog);font-weight:700}
.toggle-drawer{margin-left:auto;padding:0 10px;border:none;background:transparent;color:var(--fog);font-size:10px;height:100%;transition:color .1s}
.toggle-drawer:hover{color:var(--text)}
.drawer-body{flex:1;overflow:hidden;display:flex;flex-direction:column;min-height:0}
.dpane{display:none;flex:1;min-height:0;flex-direction:column}
.dpane.active{display:flex}
.dpane .scroll{padding:6px}

/* ─── LOG ITEMS ──────────────────────────────────────────────────────────── */
.log-item{padding:5px 8px;border-radius:var(--r);margin-bottom:2px;background:var(--b2);border-left:2px solid var(--fog);cursor:pointer;transition:background .1s}
.log-item:hover{background:var(--b3)}
.log-item.urg-critical{border-left-color:var(--red);background:var(--rlo)}
.log-item.urg-high{border-left-color:var(--orange)}
.log-item.urg-medium{border-left-color:var(--a)}
.log-row{display:flex;align-items:baseline;gap:7px}
.log-urg{font-size:7.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;flex-shrink:0;width:44px}
.log-text{flex:1;color:var(--bright);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.log-beat{font-size:8.5px;color:var(--fog);flex-shrink:0;font-variant-numeric:tabular-nums}
.log-reason{font-size:9.5px;color:var(--muted);margin-top:3px;line-height:1.4;display:none}
.log-item.expanded .log-reason{display:block}
.log-item.expanded .log-text{white-space:normal}

/* ─── CHECKPOINT ITEMS ───────────────────────────────────────────────────── */
.cp-item{padding:5px 8px;border-radius:var(--r);margin-bottom:2px;background:var(--b2);border-left:2px solid var(--teal);cursor:pointer;transition:background .1s}
.cp-item:hover{background:var(--b3)}
.cp-row{display:flex;align-items:baseline;gap:7px}
.cp-beat{font-size:8.5px;color:var(--teal);flex-shrink:0;font-variant-numeric:tabular-nums;width:40px}
.cp-text{flex:1;color:var(--bright);font-size:10.5px}
.cp-time{font-size:8px;color:var(--fog);flex-shrink:0}
.cp-snap{font-size:9px;color:var(--muted);margin-top:3px;display:none;line-height:1.5}
.cp-item.expanded .cp-snap{display:block}

/* ─── SPAWN PANE ─────────────────────────────────────────────────────────── */
.spawn-slots{display:flex;flex-direction:column;gap:5px;padding:6px;flex:1;overflow-y:auto}
.slot{background:var(--b3);border:1px solid var(--wire2);border-radius:var(--r2);padding:7px}
.slot-row{display:flex;gap:4px;margin-bottom:4px}
.slot:last-child .slot-row{margin-bottom:0}
.slot-n{font-size:8.5px;color:var(--muted);font-weight:700;flex-shrink:0;padding-top:6px;width:18px}
.slot-remove{padding:0 5px;border:none;background:transparent;color:var(--fog);font-size:11px;transition:color .1s}
.slot-remove:hover{color:var(--red)}
.launch-bar{display:flex;align-items:center;gap:8px;padding:6px;border-top:1px solid var(--wire);flex-shrink:0}
.btn-launch{padding:5px 14px;border-radius:var(--r);border:none;background:var(--violet);color:var(--white);font-family:var(--font);font-size:10px;font-weight:700;transition:opacity .1s,transform .1s}
.btn-launch:hover{opacity:.85}
.btn-launch:active{transform:scale(.95)}
.launch-msg{font-size:9.5px;color:var(--muted)}

/* ─── GPU PANE ───────────────────────────────────────────────────────────── */
.gpu-pane-content{padding:8px;flex:1;overflow-y:auto}
.gpu-sec{margin-bottom:12px}
.gpu-step{font-size:9.5px;font-weight:700;color:var(--a2);margin-bottom:3px;text-transform:uppercase;letter-spacing:.07em}
.gpu-note{font-size:9.5px;color:var(--muted);margin-bottom:5px;line-height:1.5}
.code-block{background:var(--b4);border:1px solid var(--wire2);border-radius:var(--r);padding:7px 9px;font-family:var(--font);font-size:10px;color:var(--text);line-height:1.6;white-space:pre;overflow-x:auto}
.copy-btn{margin-top:5px;padding:3px 8px;border-radius:var(--r);border:1px solid var(--wire2);background:transparent;color:var(--muted);font-size:9px;font-weight:600;transition:all .1s}
.copy-btn:hover{color:var(--text);border-color:var(--wire3)}

/* ─── TOAST ──────────────────────────────────────────────────────────────── */
.toast-stack{position:fixed;bottom:10px;right:10px;display:flex;flex-direction:column-reverse;gap:5px;z-index:9999;pointer-events:none}
.toast{padding:7px 12px;border-radius:var(--r2);font-size:10.5px;font-weight:500;will-change:transform,opacity;animation:toastIn .2s ease both;pointer-events:auto;border-left:3px solid var(--a);background:var(--b3);color:var(--white);box-shadow:0 4px 20px rgba(0,0,0,.6);max-width:260px}
.toast.success{border-left-color:var(--green)}
.toast.warning{border-left-color:var(--orange)}
.toast.error{border-left-color:var(--red)}
@keyframes toastIn{from{transform:translate3d(20px,0,0);opacity:0}to{transform:translate3d(0,0,0);opacity:1}}
@keyframes toastOut{to{transform:translate3d(20px,0,0);opacity:0}}
</style>
</head>
<body>

<header class="hdr">
  <div class="pulse-wrap" onclick="triggerBeat()" title="Click to trigger beat">
    <div class="pulse-ring"></div><div class="pulse-ring"></div>
    <div class="pulse-dot"></div>
  </div>
  <span class="hdr-title">Heartbeat</span>
  <span class="hdr-v" id="hdr-v">v3</span>
  <div class="beat-wrap" onclick="triggerBeat()" title="Trigger beat">
    <svg class="beat-svg" viewBox="0 0 28 28">
      <circle class="ring-bg" cx="14" cy="14" r="12"/>
      <circle class="ring-prog" cx="14" cy="14" r="12" id="ring-prog"/>
    </svg>
    <div class="ring-lbl" id="ring-lbl">—</div>
  </div>
  <div class="mode-grp">
    <button class="mbtn m-auto" id="mb-autonomous" onclick="setMode('autonomous')" title="Autonomous">AUTO</button>
    <button class="mbtn m-comp" id="mb-composer" onclick="setMode('composer')" title="Composer">COMP</button>
    <button class="mbtn m-pause" id="mb-paused" onclick="setMode('paused')" title="Paused">PAUSE</button>
  </div>
  <button class="cog-btn" onclick="send({type:'openSettings'})" title="Settings">&#9881;</button>
</header>

<div class="dir-bar urg-low" id="dir-bar">
  <span class="dir-label">DIRECTIVE</span>
  <span class="dir-text" id="dir-text">—</span>
  <span class="dir-urg urg-low" id="dir-urg"></span>
</div>

<div class="stats-strip">
  <div class="stat"><div class="stat-n amber" id="s-beat">0</div><div class="stat-l">Beat</div></div>
  <div class="stat"><div class="stat-n teal" id="s-agents">0</div><div class="stat-l">Agents</div></div>
  <div class="stat"><div class="stat-n" id="s-tasks">0</div><div class="stat-l">Active</div></div>
  <div class="stat"><div class="stat-n" id="s-files">0</div><div class="stat-l">Files</div></div>
  <div class="stat"><div class="stat-n" id="s-sess">—</div><div class="stat-l">Session</div></div>
</div>

<div class="main-split">
  <div class="col-fleet">
    <div class="sec-hdr">
      <span class="sec-title">Fleet</span>
      <span class="sec-badge live" id="fleet-badge">0</span>
      <div class="sec-actions">
        <button class="btn-xs" onclick="openSpawnDrawer()" title="Launch parallel agents">&#9889; Spawn</button>
        <button class="btn-xs danger" onclick="clearCompletedFleet()" title="Remove done/failed agents">Clear</button>
      </div>
    </div>
    <div class="spawn-form">
      <div class="spawn-form-row">
        <input class="inp" id="quick-prompt" placeholder="Quick spawn — describe the task…" onkeydown="if(event.key==='Enter')quickSpawn()">
        <button class="btn-spawn" onclick="quickSpawn()">&#9889; Spawn</button>
      </div>
    </div>
    <div class="scroll" id="fleet-scroll"></div>
  </div>
  <div class="col-tasks">
    <div class="sec-hdr">
      <span class="sec-title">Tasks</span>
      <span class="sec-badge" id="task-badge">0</span>
      <div class="sec-actions">
        <button class="btn-xs danger" onclick="send({type:'clearDone'})" title="Remove all done tasks">Clear done</button>
      </div>
    </div>
    <div class="add-task-form">
      <div class="add-row">
        <input class="inp" id="task-title-inp" placeholder="New task title…" onkeydown="if(event.key==='Enter')addTask()">
        <button class="btn-spawn" onclick="addTask()">+ Add</button>
      </div>
      <div class="add-opts">
        <select class="pri-select" id="task-pri-sel">
          <option value="medium">med priority</option>
          <option value="high">high priority</option>
          <option value="low">low priority</option>
        </select>
        <input class="inp" id="task-notes-inp" placeholder="Notes (optional)" style="flex:1">
      </div>
    </div>
    <div class="filter-bar">
      <button class="fbtn active" id="f-all" onclick="setFilter('all')">All</button>
      <button class="fbtn" id="f-active" onclick="setFilter('active')">Active</button>
      <button class="fbtn" id="f-in-progress" onclick="setFilter('in-progress')">In progress</button>
      <button class="fbtn" id="f-blocked" onclick="setFilter('blocked')">Blocked</button>
      <button class="fbtn" id="f-done" onclick="setFilter('done')">Done</button>
      <input class="filter-search" id="task-search" placeholder="Search…" oninput="renderTasks()">
    </div>
    <div class="scroll" id="tasks-scroll"></div>
  </div>
</div>

<div class="drawer" id="drawer">
  <div class="drawer-tabs">
    <button class="dtab active" id="dtab-log" onclick="switchDrawer('log')">Log <span class="dbadge" id="db-log">0</span></button>
    <button class="dtab" id="dtab-ckpt" onclick="switchDrawer('ckpt')">Checkpoints <span class="dbadge" id="db-ckpt">0</span></button>
    <button class="dtab" id="dtab-spawn" onclick="openSpawnDrawer()">Parallel Spawn</button>
    <button class="dtab" id="dtab-gpu" onclick="switchDrawer('gpu')">GPU Tips</button>
    <button class="toggle-drawer" onclick="toggleDrawer()">&#9662;</button>
  </div>
  <div class="drawer-body">
    <div class="dpane active" id="dpane-log"><div class="scroll" id="log-scroll"></div></div>
    <div class="dpane" id="dpane-ckpt"><div class="scroll" id="ckpt-scroll"></div></div>
    <div class="dpane" id="dpane-spawn">
      <div class="spawn-slots" id="spawn-slots"></div>
      <div class="launch-bar">
        <button class="btn-launch" onclick="launchParallel()">&#9889; Launch Parallel Fleet</button>
        <span class="launch-msg" id="launch-msg"></span>
        <button class="btn-xs" onclick="addSlot()" style="margin-left:auto">+ Agent</button>
      </div>
    </div>
    <div class="dpane" id="dpane-gpu">
      <div class="gpu-pane-content">
        <div class="gpu-sec">
          <div class="gpu-step">settings.json</div>
          <div class="gpu-note">Enable smooth scrolling + GPU acceleration:</div>
          <pre class="code-block">{"terminal.integrated.gpuAcceleration":"on","editor.cursorSmoothCaretAnimation":"on","workbench.list.smoothScrolling":true,"editor.smoothScrolling":true}</pre>
          <button class="copy-btn" onclick="copy(gpuSettings)">Copy</button>
        </div>
        <div class="gpu-sec">
          <div class="gpu-step">argv.json (Electron GPU flags)</div>
          <div class="gpu-note">File: ~/.vscode/argv.json — restart after saving.</div>
          <pre class="code-block">{"enable-hardware-gpu":true,"enable-gpu-rasterization":true,"enable-zero-copy":true}</pre>
          <button class="copy-btn" onclick="copy(gpuArgv)">Copy</button>
        </div>
      </div>
    </div>
  </div>
</div>

<div class="toast-stack" id="toast-stack"></div>

<script>
'use strict';
const vscode = acquireVsCodeApi();
let S = {tasks:[],agents:[],directives:[],checkpoints:[],mode:'paused',beatNumber:0,secondsUntilBeat:120,stats:{},currentDirective:null,focusedTaskId:null};
let beatStartMs = null, beatTotalMs = 120000;
let taskFilter = 'all', drawerOpen = false, activeDrawerTab = 'log';
let expandedTasks = new Set(), expandedLogs = new Set(), expandedCkpts = new Set(), editingTask = null;

window.addEventListener('message', ({data:m}) => {
  switch(m.type) {
    case 'state': S = {...S, ...m}; renderAll(); break;
    case 'modeChange': S.mode = m.mode; renderModes(); break;
    case 'beatStart': beatStartMs = Date.now(); beatTotalMs = (S.secondsUntilBeat || 120) * 1000; break;
    case 'nextBeat': beatStartMs = Date.now(); beatTotalMs = m.delayMs || 120000; break;
    case 'toast': toast(m.text, m.style || 'info'); break;
    case 'focusChange': S.focusedTaskId = m.focusedTaskId; renderTasks(); break;
    case 'agentsUpdate': S.agents = m.agents || S.agents; renderFleet(); renderStats(); break;
    case 'refresh': renderAll(); break;
  }
});
function send(m) { vscode.postMessage(m); }
function setMode(m) { send({type:'setMode', mode:m}); }
function triggerBeat() { send({type:'triggerBeat'}); toast('Beat triggered','info'); }

(function raf() {
  const prog = document.getElementById('ring-prog'), lbl = document.getElementById('ring-lbl');
  if (prog && beatStartMs && beatTotalMs) {
    const circ = 2 * Math.PI * 12, elapsed = Date.now() - beatStartMs, offset = circ * (1 - Math.min(elapsed / beatTotalMs, 1));
    prog.style.strokeDasharray = circ; prog.style.strokeDashoffset = offset;
    if (lbl) lbl.textContent = (secs = Math.ceil(Math.max(0, beatTotalMs - elapsed) / 1000)) > 99 ? '>1m' : secs + 's';
    const hasActive = (S.agents||[]).some(a => a.status === 'running' || a.status === 'spawning');
    prog.className = 'ring-prog' + (hasActive ? ' agents' : ''); if (lbl) lbl.className = 'ring-lbl' + (hasActive ? ' agents' : '');
  }
  requestAnimationFrame(raf);
})();
var secs;

function renderAll() { renderModes(); renderDirective(); renderStats(); renderFleet(); renderTasks(); renderLog(); renderCheckpoints(); }
function renderModes() { ['autonomous','composer','paused'].forEach(m => { const b = document.getElementById('mb-' + m); if (b) b.className = 'mbtn m-' + (m === 'autonomous' ? 'auto' : m === 'composer' ? 'comp' : 'pause') + (S.mode === m ? ' active' : ''); }); }
function renderDirective() { const d = S.currentDirective, bar = get('dir-bar'), txt = get('dir-text'), urg = get('dir-urg'); if (!bar || !txt || !urg) return; txt.textContent = d ? d.text : '—'; const u = d ? d.urgency : 'low'; bar.className = 'dir-bar urg-' + u; urg.className = 'dir-urg urg-' + u; urg.textContent = d ? d.urgency.toUpperCase() : ''; }
function renderStats() { const run = (S.agents||[]).filter(a=>a.status==='running'||a.status==='spawning').length, act = (S.tasks||[]).filter(t=>t.status !== 'done').length; set('s-beat', S.beatNumber || 0); set('s-agents', run); set('s-tasks', act); set('s-files', S.stats?.files || 0); set('s-sess', S.stats?.session || '—'); }

function renderFleet() {
  const wrap = get('fleet-scroll'), badge = get('fleet-badge');
  if (!wrap) return;
  const agents = S.agents || [], running = agents.filter(a => a.status==='running'||a.status==='spawning');
  if (badge) { badge.textContent = running.length; badge.className = 'sec-badge' + (running.length > 0 ? ' live' : ''); }
  if (agents.length === 0) { wrap.innerHTML = '<div class="fleet-empty"><div class="fleet-empty-icon">&#9675;</div><div class="fleet-empty-text">No agents tracked.<br>Use Spawn to launch parallel agents.</div></div>'; return; }
  const rank = s => s==='spawning'?0:s==='running'?1:s==='stalled'?2:s==='restarting'?3:s==='pending'?4:10;
  const sorted = [...agents].sort((a,b) => rank(a.status) - rank(b.status) || b.spawnedAt - a.spawnedAt);
  wrap.innerHTML = sorted.map(a => agentCardHtml(a)).join('');
}
function agentCardHtml(a) {
  const elapsed = elStr(a.spawnedAt), statusCls = 'ac-status-badge s-' + a.status, scopeChips = (a.fileScope||[]).map(p => '<span class="scope-chip" title="'+esc(p)+'">'+esc(p)+'</span>').join(''), progress = typeof a.progress === 'number' ? a.progress : 0;
  const actionsVisible = ['running','spawning','stalled','restarting'].includes(a.status);
  const sid = String(a.id).replace(/'/g, "\\'"), stitle = String(a.title||'').replace(/'/g, "\\'").replace(/\\/g, '\\\\');
  const actions = actionsVisible ? '<div class="ac-actions"><button class="ac-btn complete" onclick="completeAgent(\''+sid+'\')" title="Mark complete">Done</button><button class="ac-btn nudge" onclick="nudgeAgent(\''+sid+'\',\''+stitle+'\')" title="Nudge">Nudge</button><button class="ac-btn cancel" onclick="cancelAgent(\''+sid+'\')" title="Cancel">Cancel</button></div>' : (a.agentNotes ? '<div class="ac-agent-notes" style="font-size:9px;color:var(--muted);margin-top:4px">'+esc(a.agentNotes)+'</div>' : '');
  return '<div class="agent-card s-'+a.status+'"><div class="ac-row1"><div class="ac-led s-'+a.status+'"></div><div class="ac-title" title="'+esc(a.title)+'">'+esc(a.title)+'</div><span class="'+statusCls+'">'+a.status+'</span><span class="ac-elapsed">'+elapsed+'</span></div><div class="ac-prog"><div class="ac-prog-fill s-'+a.status+'" style="width:'+progress+'%"></div></div>'+(scopeChips ? '<div class="ac-scopes">'+scopeChips+'</div>' : '')+actions+'</div>';
}
function completeAgent(id) { send({type:'markAgentComplete', agentId:id}); toast('Agent marked complete','success'); }
function cancelAgent(id) { send({type:'cancelAgent', agentId:id, reason:'User cancelled from dashboard'}); toast('Agent cancelled','warning'); }
function nudgeAgent(id, title) { send({type:'spawnAgent', prompt:'[NUDGE] Check in on: '+title+'. Report progress and blockers. Agent ID: '+id}); toast('Nudge sent','info'); }
function clearCompletedFleet() { send({type:'clearCompletedFleet'}); toast('Clearing completed agents…','info'); }
function quickSpawn() { const inp = get('quick-prompt'); if (!inp || !inp.value.trim()) return; send({type:'spawnAgent', prompt: inp.value.trim()}); inp.value = ''; toast('Spawned in Cursor Composer','info'); }

function setFilter(f) { taskFilter = f; ['all','active','in-progress','blocked','done'].forEach(v => { const b = get('f-'+v); if (b) b.className = 'fbtn' + (v === f ? ' active' : ''); }); renderTasks(); }
function renderTasks() {
  const wrap = get('tasks-scroll'), badge = get('task-badge'); if (!wrap) return;
  const search = (get('task-search')?.value || '').toLowerCase(); let tasks = S.tasks || [];
  if (taskFilter !== 'all') tasks = taskFilter === 'active' ? tasks.filter(t => t.status !== 'done') : tasks.filter(t => t.status === taskFilter);
  if (search) tasks = tasks.filter(t => t.title.toLowerCase().includes(search) || (t.notes||'').toLowerCase().includes(search) || (t.agentNotes||'').toLowerCase().includes(search));
  const rank = s => s==='in-progress'?0:s==='blocked'?1:s==='todo'?2:3;
  tasks = [...tasks].sort((a,b) => { if (a.id === S.focusedTaskId) return -1; if (b.id === S.focusedTaskId) return 1; return rank(a.status) - rank(b.status); });
  if (badge) badge.textContent = (S.tasks||[]).filter(t => t.status !== 'done').length;
  if (tasks.length === 0) { wrap.innerHTML = '<div style="padding:16px;text-align:center;color:var(--fog);font-size:10.5px">No tasks' + (search ? ' matching search' : '') + '</div>'; return; }
  wrap.innerHTML = tasks.map(t => taskCardHtml(t)).join('');
}
function taskCardHtml(t) {
  const focused = t.id === S.focusedTaskId, expanded = expandedTasks.has(t.id), editing = editingTask === t.id, cardCls = 'task-card s-'+t.status+' p-'+t.priority+(focused?' focused':'');
  const titleEl = editing ? '<input class="tc-title-edit" id="edit-'+t.id+'" value="'+esc(t.title)+'" onblur="commitEdit(\\''+t.id+'\\')" onkeydown="if(event.key===\\'Enter\\')commitEdit(\\''+t.id+'\\');if(event.key===\\'Escape\\'){editingTask=null;renderTasks();}">' : '<span class="tc-title" ondblclick="startEdit(\\''+t.id+'\\')" title="'+esc(t.title)+'">'+esc(t.title)+'</span>';
  const priText = t.priority === 'high' ? 'HIGH' : t.priority === 'medium' ? 'MED' : 'LOW', fileChip = t.file ? '<span class="tc-file" title="'+esc(t.file)+'">'+esc(baseName(t.file))+'</span>' : '';
  const notesSection = '<div><div class="tc-notes-lbl">Notes</div><textarea class="tc-notes-input" id="notes-'+t.id+'" placeholder="Add notes…" onblur="saveNotes(\\''+t.id+'\\')">'+esc(t.notes||'')+'</textarea></div>';
  const agentNotesSection = t.agentNotes ? '<div><div class="tc-notes-lbl" style="color:var(--violet)">Agent notes</div><div class="tc-agent-notes">'+esc(t.agentNotes)+'</div></div>' : '';
  return '<div class="'+cardCls+'" id="tc-'+t.id+'"><div class="tc-header"><div class="tc-dot s-'+t.status+'" onclick="cycleStatus(\\''+t.id+'\\')" title="Click to cycle status"></div>'+titleEl+'<button class="tc-expand" onclick="toggleExpand(\\''+t.id+'\\')" title="Expand/collapse">'+(expanded?'&#9652;':'&#9662;')+'</button></div><div class="tc-meta"><span class="pri-badge p-'+t.priority+'" onclick="cyclePriority(\\''+t.id+'\\')" title="Change priority">'+priText+'</span>'+fileChip+'<span class="tc-age">'+timeSince(t.updatedAt)+'</span></div><div class="tc-body'+(expanded?' open':'')+'" id="tbody-'+t.id+'">'+notesSection+agentNotesSection+'<div class="tc-actions"><button class="tc-act-btn focus-btn'+(focused?' active':'')+'" onclick="toggleFocus(\\''+t.id+'\\')">'+(focused?'★ Focused':'☆ Focus')+'</button><button class="tc-act-btn spawn-btn" onclick="spawnForTask(\\''+t.id+'\\')">Spawn</button><button class="tc-act-btn delete-btn" onclick="deleteTask(\\''+t.id+'\\')">Delete</button></div></div></div>';
}
function toggleExpand(id) { if (expandedTasks.has(id)) expandedTasks.delete(id); else expandedTasks.add(id); renderTasks(); if (expandedTasks.has(id) && editingTask !== id) setTimeout(() => { const el = get('notes-'+id); if (el) el.focus(); }, 40); }
function startEdit(id) { editingTask = id; expandedTasks.add(id); renderTasks(); setTimeout(() => { const el = get('edit-'+id); if (el) { el.focus(); el.select(); } }, 20); }
function commitEdit(id) { const el = get('edit-'+id); if (!el) return; const title = el.value.trim(); if (title) send({type:'updateTask', id, patch:{title}}); editingTask = null; renderTasks(); }
function saveNotes(id) { const el = get('notes-'+id); if (!el) return; send({type:'updateTask', id, patch:{notes: el.value}}); }
const STATUS_CYCLE = ['todo','in-progress','blocked','done'];
function cycleStatus(id) { const t = (S.tasks||[]).find(x => x.id === id); if (!t) return; const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(t.status) + 1) % STATUS_CYCLE.length]; send({type:'updateTask', id, patch:{status:next}}); }
const PRI_CYCLE = ['low','medium','high'];
function cyclePriority(id) { const t = (S.tasks||[]).find(x => x.id === id); if (!t) return; const next = PRI_CYCLE[(PRI_CYCLE.indexOf(t.priority) + 1) % PRI_CYCLE.length]; send({type:'updateTask', id, patch:{priority:next}}); }
function toggleFocus(id) { send({type:'setFocus', taskId: S.focusedTaskId === id ? null : id}); }
function spawnForTask(id) { send({type:'spawnAgent', taskId: id}); toast('Spawning agent for task…','info'); }
function deleteTask(id) { if (!confirm('Delete this task?')) return; send({type:'deleteTask', id}); }
function addTask() { const titleEl = get('task-title-inp'), priEl = get('task-pri-sel'), notesEl = get('task-notes-inp'), title = titleEl?.value.trim(); if (!title) return; send({type:'addTask', title, notes: notesEl?.value.trim() || undefined, priority: priEl?.value}); if (titleEl) titleEl.value = ''; if (notesEl) notesEl.value = ''; if (priEl) priEl.value = 'medium'; }

function renderLog() { const wrap = get('log-scroll'), badge = get('db-log'); if (!wrap) return; const directives = [...(S.directives||[])].reverse(); if (badge) badge.textContent = directives.length; if (directives.length === 0) { wrap.innerHTML = '<div style="padding:12px;color:var(--fog);font-size:10px;text-align:center">No directives yet</div>'; return; } wrap.innerHTML = directives.map(d => { const expanded = expandedLogs.has(d.id); return '<div class="log-item urg-'+d.urgency+(expanded?' expanded':'')+'" onclick="toggleLogExpand(\\''+d.id+'\\')"><div class="log-row"><span class="log-urg" style="color:'+urgColor(d.urgency)+'">'+d.urgency.toUpperCase()+'</span><span class="log-text">'+esc(d.text)+'</span><span class="log-beat">#'+d.beatNumber+'</span></div>'+(d.reasoning ? '<div class="log-reason">'+esc(d.reasoning)+'</div>' : '')+'</div>'; }).join(''); }
function toggleLogExpand(id) { if (expandedLogs.has(id)) expandedLogs.delete(id); else expandedLogs.add(id); renderLog(); }

function renderCheckpoints() { const wrap = get('ckpt-scroll'), badge = get('db-ckpt'); if (!wrap) return; const cps = [...(S.checkpoints||[])].reverse(); if (badge) badge.textContent = cps.length; if (cps.length === 0) { wrap.innerHTML = '<div style="padding:12px;color:var(--fog);font-size:10px;text-align:center">No checkpoints</div>'; return; } wrap.innerHTML = cps.map(cp => { const expanded = expandedCkpts.has(cp.id), snap = (cp.taskSnapshot||[]).map(t => t.status+' '+t.title).join(' · '); return '<div class="cp-item'+(expanded?' expanded':'')+'" onclick="toggleCpExpand(\\''+cp.id+'\\')"><div class="cp-row"><span class="cp-beat">#'+cp.beatNumber+'</span><span class="cp-text">'+esc(cp.summary)+'</span><span class="cp-time">'+timeSince(cp.timestamp)+'</span></div>'+(snap ? '<div class="cp-snap">'+esc(snap)+'</div>' : '')+'</div>'; }).join(''); }
function toggleCpExpand(id) { if (expandedCkpts.has(id)) expandedCkpts.delete(id); else expandedCkpts.add(id); renderCheckpoints(); }

function toggleDrawer() { drawerOpen = !drawerOpen; const d = get('drawer'), btn = d?.querySelector('.toggle-drawer'); if (d) d.className = 'drawer' + (drawerOpen ? ' open' : ''); if (btn) btn.textContent = drawerOpen ? '&#9662;' : '&#9650;'; }
function switchDrawer(tab) { if (!drawerOpen || activeDrawerTab !== tab) { drawerOpen = true; const d = get('drawer'); if (d) d.className = 'drawer open'; } activeDrawerTab = tab; ['log','ckpt','spawn','gpu'].forEach(t => { const tab_el = get('dtab-'+t), pane = get('dpane-'+t); if (tab_el) tab_el.className = 'dtab' + (t === tab ? ' active' : ''); if (pane) pane.className = 'dpane' + (t === tab ? ' active' : ''); }); }
function openSpawnDrawer() { switchDrawer('spawn'); ensureSpawnSlots(); }

let spawnSlots = [{title:'',scope:'',prompt:''},{title:'',scope:'',prompt:''}];
function ensureSpawnSlots() { if (spawnSlots.length === 0) spawnSlots.push({title:'',scope:'',prompt:''}); renderSpawnSlots(); }
function renderSpawnSlots() { const wrap = get('spawn-slots'); if (!wrap) return; wrap.innerHTML = spawnSlots.map((s,i) => '<div class="slot"><div class="slot-row"><span class="slot-n">'+(i+1)+'</span><input class="inp" placeholder="Agent title…" value="'+esc(s.title)+'" oninput="spawnSlots['+i+'].title=this.value"><input class="inp" placeholder="File scope (glob e.g. src/auth/**)" value="'+esc(s.scope)+'" oninput="spawnSlots['+i+'].scope=this.value"><button class="slot-remove" onclick="removeSlot('+i+')">×</button></div><textarea class="inp" style="width:100%;resize:vertical;min-height:48px" placeholder="Task prompt…" oninput="spawnSlots['+i+'].prompt=this.value">'+esc(s.prompt)+'</textarea></div>').join(''); }
function addSlot() { spawnSlots.push({title:'',scope:'',prompt:''}); renderSpawnSlots(); }
function removeSlot(i) { spawnSlots.splice(i,1); renderSpawnSlots(); }
function launchParallel() { const valid = spawnSlots.filter(s => s.title.trim() && s.scope.trim() && s.prompt.trim()); if (valid.length === 0) { set('launch-msg','Fill in at least one complete agent slot.'); return; } const specs = valid.map(s => ({title: s.title.trim(), fileScope: s.scope.trim().split(',').map(p=>p.trim()).filter(Boolean), prompt: s.prompt.trim(), mode: 'composer'})); send({type:'spawnParallelAgents', specs}); toast('Launching '+specs.length+' parallel agent(s)…','success'); set('launch-msg', 'Launched '+specs.length+' agent(s)'); spawnSlots = [{title:'',scope:'',prompt:''}]; renderSpawnSlots(); }

function get(id) { return document.getElementById(id); }
function set(id, v) { const el = get(id); if (el) el.textContent = v; }
function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function baseName(p) { return p.split(/[\\\\/]/).pop() || p; }
function timeSince(ts) { const s = Math.floor((Date.now() - ts) / 1000); if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s/60) + 'm ago'; if (s < 86400) return Math.floor(s/3600) + 'h ago'; return Math.floor(s/86400) + 'd ago'; }
function elStr(ts) { const s = Math.floor((Date.now() - ts) / 1000); if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s/60) + 'm ' + (s%60) + 's'; return Math.floor(s/3600) + 'h ' + Math.floor((s%3600)/60) + 'm'; }
function urgColor(u) { return u==='critical'?'var(--red)':u==='high'?'var(--orange)':u==='medium'?'var(--a2)':'var(--fog)'; }

function toast(text, style) { const stack = get('toast-stack'); if (!stack) return; const el = document.createElement('div'); el.className = 'toast ' + (style || 'info'); el.textContent = text; stack.appendChild(el); setTimeout(() => { el.style.animation = 'toastOut .2s ease both'; setTimeout(() => el.remove(), 250); }, 3200); }
const gpuSettings = JSON.stringify({"terminal.integrated.gpuAcceleration":"on","editor.cursorSmoothCaretAnimation":"on","workbench.list.smoothScrolling":true,"editor.smoothScrolling":true}, null, 2);
const gpuArgv = JSON.stringify({"enable-hardware-gpu":true,"enable-gpu-rasterization":true,"enable-zero-copy":true}, null, 2);
function copy(text) { navigator.clipboard.writeText(text).then(() => toast('Copied!','success')).catch(() => toast('Copy failed','error')); }

ensureSpawnSlots(); renderAll();
</script>
</body>
</html>`;
}
