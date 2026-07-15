'use strict';

/**
 * Minimal SCORM 1.2 adapter. Finds the LMS API (walking parent/opener frames
 * per the spec), reports status / score / suspend data, and is a silent
 * no-op when the module runs outside an LMS.
 */
class ScormAdapter {
  constructor() {
    this.api = null;
    this.ready = false;
  }

  findAPI(win) {
    let tries = 0;
    while (win && tries < 12) {
      if (win.API) return win.API;
      if (win.parent && win.parent !== win) { win = win.parent; tries++; continue; }
      break;
    }
    try {
      if (window.opener) return this.findAPI(window.opener);
    } catch { /* cross-origin opener */ }
    return null;
  }

  init() {
    try {
      this.api = this.findAPI(window);
      if (!this.api) return false;
      this.ready = this.api.LMSInitialize('') === 'true';
      if (this.ready) {
        // Mark incomplete on first launch so the LMS tracks the attempt.
        const status = this.api.LMSGetValue('cmi.core.lesson_status');
        if (status === 'not attempted' || status === '') {
          this.api.LMSSetValue('cmi.core.lesson_status', 'incomplete');
          this.api.LMSCommit('');
        }
      }
      return this.ready;
    } catch {
      return false;
    }
  }

  setStatus(status) {
    // completed | passed | failed | incomplete
    if (!this.ready) return;
    try {
      this.api.LMSSetValue('cmi.core.lesson_status', status);
      this.api.LMSCommit('');
    } catch { /* ignore */ }
  }

  setScore(pct) {
    if (!this.ready) return;
    try {
      this.api.LMSSetValue('cmi.core.score.raw', String(Math.round(pct)));
      this.api.LMSSetValue('cmi.core.score.min', '0');
      this.api.LMSSetValue('cmi.core.score.max', '100');
      this.api.LMSCommit('');
    } catch { /* ignore */ }
  }

  setSuspendData(blob) {
    if (!this.ready) return;
    try {
      this.api.LMSSetValue('cmi.suspend_data', String(blob).slice(0, 4000));
      this.api.LMSCommit('');
    } catch { /* ignore */ }
  }

  getSuspendData() {
    if (!this.ready) return null;
    try { return this.api.LMSGetValue('cmi.suspend_data') || null; } catch { return null; }
  }

  finish() {
    if (!this.ready) return;
    try {
      this.api.LMSCommit('');
      this.api.LMSFinish('');
    } catch { /* ignore */ }
    this.ready = false;
  }
}

window.ScormAdapter = ScormAdapter;
