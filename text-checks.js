/**
 * Text checks for free-response boxes, run by the `checkText` action:
 *   { "action": "checkText", "check": "takeaways", "var": "learnerTakeaways" }
 * Each check takes the learner's text and returns variables to set.
 *
 * The same function runs inside Articulate Storyline's "Execute JavaScript"
 * trigger: read the text with GetPlayer().GetVar(...) and write each returned
 * key back with SetVar(...).
 *
 * This is coaching, never grading: keyword matching can't understand meaning,
 * so Maya only ever asks softly ("Does it have enough about…?") and the result
 * never touches the score.
 *
 * WORD LISTS
 *   words:   matched at the START of a word, with small typos allowed
 *            ("chart" also finds "charting", "chrt"; "interp" finds "interpeter").
 *            Typos: 1 letter for 5–7 letter entries, 2 letters for 8+, none below 5.
 *   phrases: matched exactly, anywhere in the (normalized) text.
 * Test changes with: node test-text-checks.js (add a sample note for anything it misjudges)
 */
(function (root) {
  'use strict';

  // ── The key ideas, in the order Maya asks about missing ones ──────────────
  var CONCEPTS = [
    {
      key: 'tk_medical',
      ask: 'when to call a human interpreter',
      // "translator" alone usually means a person ("call a translator"), but not when it names
      // the device: "translator app", "AI translator", "Lingo's translator".
      test: personTranslator,
      words: ['interp', 'interpreter', 'escalat', 'certified', 'qualified', 'languageline'],
      phrases: ['human', 'a person', 'real person', 'live person', 'in person', 'medical translator',
                'human translator', 'live translator', 'language line', 'language services',
                'interpreting services', 'phone line', 'video remote', 'vri', 'staff translator',
                'get help translating', 'call for help']
    },
    {
      key: 'tk_verify',
      ask: 'checking that the patient understood',
      words: ['teachback', 'repeat', 'verify', 'verif', 'confirm', 'understood', 'understand',
              'comprehen', 'clarif', 'confus', 'demonstrat', 'rephrase', 'restate', 'nonverbal'],
      phrases: ['teach back', 'repeat back', 'say it back', 'tell it back', 'tell you back',
                'explain it back', 'explain back', 'own words', 'show you', 'show me',
                'back translat', 'check understanding', 'check for understanding', 'make sure they get',
                'make sure they know', 'make sure they follow', 'nod', 'body language', 'facial', 'nodding',
                'non verbal', 'cues', 'looks lost', 'yes doesn', 'just saying yes', 'says yes',
                'open ended', 'yes no question', 'yes or no', 'really get it', 'they get it']
    },
    {
      key: 'tk_emergency',
      ask: 'emergencies',
      words: ['emergency', 'emergen', 'urgent', 'urgency', 'crash', 'unstable',
              'lifethreatening'],
      phrases: ['critical', 'code blue', 'rapid response', 'life threatening', 'best available', 'best option',
                'whatever is available', 'whatever you have', 'what you have', 'what s available',
                'don t wait', 'cant wait', 'can t wait', 'no time', 'time sensitive', 'chest pain',
                'stroke', 'no interpreter available', 'interpreter isn t available', 'until the interpreter',
                'while you wait', 'while waiting', 'stat']
    },
    {
      key: 'tk_document',
      ask: 'what to chart afterward',
      words: ['document', 'chart', 'record', 'charting'],
      phrases: ['write down', 'write it down', 'write it in', 'note it', 'note which', 'note what',
                'note that', 'note why', 'make a note', 'notes', 'log it', 'log which', 'log what',
                'ehr', 'emr', 'epic', 'which method', 'method used', 'what you used', 'which tool']
    },
    {
      key: 'tk_routine',
      ask: 'when Lingo is the right tool',
      words: ['routine', 'simple', 'basic', 'everyday', 'schedul', 'appointment', 'pharmacy',
              'logistic', 'casual', 'nonmedical', 'nonclinical', 'nonurgent', 'practical', 'minor'],
      phrases: ['small talk', 'visiting hours', 'directions', 'comfort', 'low risk', 'low stakes',
                'general question', 'quick question', 'day to day', 'meals', 'food', 'water',
                'blanket', 'bathroom', 'parking', 'wifi', 'tv remote', 'non medical', 'everyday stuff',
                'easy stuff', 'easy things', 'lingo is fine', 'lingo is good for', 'lingo works for',
                'fine on lingo', 'ok for lingo', 'okay for lingo', 'lingo is great for',
                'not for medical', 'not for anything medical', 'not for meds', 'not for the medical',
                'small stuff', 'little stuff', 'small things', 'little things', 'lingo s fine', 'lingo s ok',
                'lingo s good', 'lingo is ok', 'lingo ok', 'lingo is fine', 'meal', 'app is fine', 'app is ok',
                'app is good for']
    }
  ];

  // Words that soften or flip a sentence about Lingo and medical topics.
  var SOFTENERS = /\b(interp|human|person|not|never|no|don't|dont|don t|won t|wont|wouldn t|wouldnt|shouldn t|shouldnt|can t|cant|isn t|isnt|avoid|except|only|unless|but|instead|careful|caution)/;
  // Logistics about a medical topic ("your meds are coming in 10 minutes") is routine, not a misconception.
  var LOGISTICS = /\b(coming|on the way|on its way|arriv|in \d+ min|minutes|be right|ready soon|is late|delayed)\b/;
  // "Everything except consent" still hands Lingo most medical talk; "everything except medical" doesn't.
  var BROAD_EXCEPTION = /\b(except|but not|besides|other than) (for )?(anything |the )?(medical|clinical|serious|important|meds|medication|health)/;
  var TOOL = /\b(lingo|app|ai|translation tool|tablet)\b/;
  var MEDICAL = /\b(medical|medication|medicine|meds|consent|diagnos|surgery|dosage|dose|insulin|prescription|procedure|discharge instructions)/;
  var EVERYTHING = /\b(everything|anything|always|all the time|all situations|any situation)\b/;

  function personTranslator(text) {
    var re = / translat(or|ors|er|ers) /g, m;
    while ((m = re.exec(text))) {
      var before = text.slice(Math.max(0, m.index - 14), m.index);
      var after = text.slice(m.index + m[0].length - 1, m.index + m[0].length + 10);
      if (/(\bai|\bapp|lingo s|lingo|medical|\bthe ai|digital|online|google)\s*$/.test(before)) continue;
      if (/^ (app|tool|device|tablet|program|software|on |feature)/.test(after)) continue;
      return true;
    }
    return false;
  }

  function editDistance(a, b) {
    var d = [], i, j;
    for (i = 0; i <= a.length; i++) d[i] = [i];
    for (j = 0; j <= b.length; j++) d[0][j] = j;
    for (i = 1; i <= a.length; i++) {
      for (j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1,
                           d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return d[a.length][b.length];
  }

  function normalize(raw) {
    return ' ' + String(raw || '').toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/->|→|=>|>/g, ' to ')
      .replace(/\bw\//g, 'with ')
      .replace(/\bpts?\b/g, 'patient')
      .replace(/\b(non|not)[\s-]+(medical|urgent|verbal|clinical)\b/g, function (m, a, b) { return a === 'non' ? 'non' + b : 'not ' + b; })
      .replace(/\bteach[\s-]+back\b/g, 'teachback teach back')
      .replace(/\blife[\s-]+threatening\b/g, 'lifethreatening life threatening')
      .replace(/(^|\s)\(?\d+[).:]\s/g, ' . ')   // numbered lists: 1) 2. 3:
      .replace(/[.;!?\n\r•]+/g, ' . ')
      .replace(/,/g, ' , ')
      .replace(/[^a-z0-9'., ]+/g, ' ')
      .replace(/'/g, ' ')
      .replace(/\s+/g, ' ').trim() + ' ';
  }

  function takeaways(raw) {
    var text = normalize(raw);
    var words = text.split(' ').filter(function (w) { return w && w !== '.' && w !== ','; });

    function hasWord(target) {
      var allowed = target.length >= 8 ? 2 : target.length >= 5 ? 1 : 0;
      for (var i = 0; i < words.length; i++) {
        var w = words[i];
        if (w.indexOf(target) === 0) return true;
        if (allowed && w.length >= 4 && Math.abs(w.length - target.length) <= allowed &&
            editDistance(w, target) <= allowed) return true;
      }
      return false;
    }
    // Phrases match at the start of a word; short ones (4 letters or fewer) only as whole words.
    function hasPhrase(p) {
      var q = ' ' + p.replace(/'/g, ' ').replace(/\s+/g, ' ');
      return text.indexOf(p.length <= 4 ? q + ' ' : q) !== -1;
    }

    var out = {}, missing = [], count = 0;
    CONCEPTS.forEach(function (c) {
      var found = c.words.some(hasWord) || c.phrases.some(hasPhrase) || (c.test ? c.test(text) : false);
      out[c.key] = found;
      if (found) count++; else missing.push(c.ask);
    });

    // Misconceptions worth a gentle question, checked clause by clause:
    // "use Lingo for medical things" or "use Lingo for everything", with nothing softening it.
    var clauses = text.split(/ [.,] /);
    var risky = clauses.some(function (s) {
      if (!TOOL.test(s)) return false;
      if (EVERYTHING.test(s) && /\b(except|besides|other than)\b/.test(s) && !BROAD_EXCEPTION.test(s)) return true;
      return (MEDICAL.test(s) || EVERYTHING.test(s)) && !SOFTENERS.test(s) && !LOGISTICS.test(s);
    });

    var reply;
    if (words.length < 6) {
      reply = 'Could you say a little more? I want to be sure I get this right tonight.';
    } else if (risky) {
      reply = 'This is great! Just to double-check: is Lingo OK for medical questions too, or is that when I’d call an interpreter?';
    } else if (missing.length === 0) {
      reply = '';
    } else if (missing.length === 1) {
      reply = 'This is great! Does it have enough about ' + missing[0] + '?';
    } else {
      reply = 'This is great! Does it have enough about ' + missing[0] + '? And maybe ' + missing[1] + '?';
    }

    out.tk_count = count;
    out.tk_risky = risky;
    out.tk_complete = !risky && missing.length === 0 && words.length >= 6;
    out.mayaReply = reply;
    out.mayaDone = 'Thank you! I really appreciate your help! It’s printed 🖨️ and I put it right next to Clara’s notes. Here’s a photo to prove it!';
    return out;
  }

  var checks = { takeaways: takeaways, _concepts: CONCEPTS, _normalize: normalize };
  root.TEXT_CHECKS = checks;
  if (typeof module !== 'undefined' && module.exports) module.exports = checks;
})(typeof window !== 'undefined' ? window : globalThis);
