const { spawn } = require("child_process");
const { extractEvents } = require('./progressParser');

function runGeminiPrompt(repoPath, prompt, opts = {}) {
  const { io, channelId = 'fix', model: modelOverride } = opts;
  // flash-lite: faster per fix and has its own (larger) free-tier quota
  const model = modelOverride || process.env.GEMINI_CLI_MODEL || "gemini-3.5-flash-lite";
  const emit = (type, message, meta) => {
    try {
      if (io) {
        io.to(channelId).emit('fix-progress', {
          channelId,
          type,           // 'start' | 'info' | 'command' | 'error' | 'complete'
          message,
          meta: meta || null,
          ts: Date.now(),
        });
      }
    } catch (_) {}
  };
  return new Promise((resolve, reject) => {
    const isWin = process.platform === "win32";
    const geminiCmd = isWin ? "gemini.cmd" : "gemini";

    // Use --apply to allow edits directly
    const args = ["-m", model, "-y"];

    emit('start', `Starting fixes in ${repoPath}`);

    const child = spawn(geminiCmd, args, {
      shell: true,
      env: process.env,
      cwd: repoPath,
    });

    let out = "";
    let err = "";

    child.stdout.on("data", (d) => {
      const text = d.toString();
      out += text;
      const events = extractEvents(text);
      events.forEach((evt) => emit(evt.type, evt.message, evt.meta));
    });
    child.stderr.on("data", (d) => {
      const text = d.toString();
      err += text;
      const events = extractEvents(text);
      if (events.length > 0) {
        events.forEach((evt) => emit(evt.type, evt.message, evt.meta));
      } else {
        text.split(/\r?\n/).forEach((line) => {
          const msg = line.trim();
          if (msg) emit('error', msg);
        });
      }
    });

    child.on("error", (e) => {
      emit('error', `Spawn error: ${e.message}`);
      reject(e);
    });

    child.on("close", (code) => {
      if (code !== 0) {
        const msg = `Gemini exited ${code}: ${err}`;
        emit('error', msg, { code });
        return reject(new Error(msg));
      }
      const final = out.trim();
      // The CLI exits 0 even when every API call failed (e.g. quota exhausted),
      // so treat "no output + API error" as a failure instead of a silent success.
      if (!final && /Error when talking to Gemini API|RESOURCE_EXHAUSTED|status: 429/.test(err)) {
        const msg = /RESOURCE_EXHAUSTED|429/.test(err)
          ? `Gemini quota exceeded for model ${model}. Try later or set GEMINI_CLI_MODEL to another model.`
          : 'Gemini CLI could not reach the Gemini API.';
        emit('error', msg);
        return reject(new Error(msg));
      }
      emit('complete', 'Gemini finished successfully');
      resolve(final);
    });

    // 👇 Pass the prompt via stdin so Gemini treats it as instructions for edits
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

exports.runGeminiPrompt = runGeminiPrompt;
