(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function setStatus(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle("error", isError);
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
    return body;
  }

  function addWarning(parent, text) {
    const element = document.createElement("div");
    element.className = "warning";
    element.textContent = text;
    parent.appendChild(element);
  }

  function renderHealth(health) {
    const provider = health.providers || {};
    const values = [
      `extractor: ${provider.extractor}`,
      `embedder: ${provider.embedder}`,
      `generator: ${provider.generator}`,
    ];
    $("health").textContent = `Local service ready · ${values.join(" · ")}`;
  }

  async function loadHealth() {
    try {
      renderHealth(await request("/health"));
    } catch (error) {
      setStatus($("health"), `Local service unavailable: ${error.message}`, true);
    }
  }

  function extensionIsText(file) {
    return file.type.startsWith("text/") || /\.(txt|md|json|csv|log)$/i.test(file.name);
  }

  async function filePayload(file) {
    if (file.size > 700000) throw new Error("File exceeds the local UI upload limit (700 KB).");
    if (extensionIsText(file)) {
      return { modality: "text", content: await file.text(), source_name: file.name };
    }
    const buffer = await file.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    return {
      modality: file.type.startsWith("image/") ? "image" : file.type.startsWith("audio/") ? "audio" : "document",
      content_base64: btoa(binary),
      source_name: file.name,
      metadata: { mime_type: file.type || "application/octet-stream" },
    };
  }

  async function indexSource() {
    const status = $("source-status");
    setStatus(status, "Normalizing locally…");
    try {
      const file = $("source-file").files[0];
      let payload;
      if (file) {
        payload = await filePayload(file);
      } else {
        payload = {
          modality: "text",
          source_name: $("source-name").value || "inline-text",
          content: $("source-text").value,
        };
      }
      const result = await request("/v1/sources", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (result.status === "needs_extractor") {
        setStatus(status, "Not indexed or retained: an extractor is not configured.");
      } else if (result.status === "rejected") {
        setStatus(status, result.warnings.join(" "), true);
      } else {
        setStatus(status, `Indexed ${result.chunks.length} chunk(s) from ${result.source_name}.`);
      }
    } catch (error) {
      setStatus(status, error.message, true);
    }
  }

  function renderEvidence(items) {
    const list = $("evidence-list");
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No matching evidence is available in the in-memory index.";
      list.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      const card = document.createElement("article");
      card.className = "evidence-card";
      const meta = document.createElement("div");
      meta.className = "evidence-meta";
      const id = document.createElement("code");
      id.textContent = item.chunk_id;
      meta.appendChild(id);
      const score = document.createElement("span");
      score.textContent = `hybrid ${Number(item.hybrid_score).toFixed(3)}`;
      meta.appendChild(score);
      const location = document.createElement("span");
      location.textContent = `offset ${item.location.start}–${item.location.end}`;
      meta.appendChild(location);
      const source = document.createElement("span");
      source.textContent = item.provenance.source_name;
      meta.appendChild(source);
      const hashes = document.createElement("span");
      hashes.textContent = `source hash: ${item.provenance.source_content_hash} · chunk hash: ${item.content_hash}`;
      meta.appendChild(hashes);
      const text = document.createElement("p");
      text.className = "evidence-text";
      text.textContent = item.text;
      card.append(meta, text);
      list.appendChild(card);
    });
  }

  async function runQuery() {
    const status = $("query-status");
    setStatus(status, "Running local triage and retrieval…");
    try {
      const result = await request("/v1/query", {
        method: "POST",
        body: JSON.stringify({
          query: $("query").value,
          top_k: Number($("top-k").value),
          query_vector: $("fixture-query-vector").value.trim() ? JSON.parse($("fixture-query-vector").value) : null,
        }),
      });
      const triage = result.triage;
      $("triage-panel").classList.remove("hidden");
      $("triage-decision").textContent = triage.decision;
      $("triage-message").textContent = triage.user_message || "No safety rule matched this query.";
      $("retrieval-status").textContent = `Retrieval status: ${result.retrieval_status}`;
      $("evidence-panel").classList.remove("hidden");
      const warnings = $("warnings");
      warnings.replaceChildren();
      (result.warnings || []).forEach((warning) => addWarning(warnings, warning));
      renderEvidence(result.evidence || []);
      setStatus(status, "Query complete. The result is evidence-only.");
    } catch (error) {
      setStatus(status, error.message, true);
    }
  }

  $("index-source").addEventListener("click", indexSource);
  $("run-query").addEventListener("click", runQuery);
  $("load-demo").addEventListener("click", async () => {
    try {
      const fixtures = [
        { name: "synthetic-demo-garden.txt", text: "Synthetic garden note: basil grows best in bright light and evenly moist soil.", vector: [1, 0] },
        { name: "synthetic-demo-bicycle.txt", text: "Synthetic bicycle note: tire pressure is checked with a working gauge before a ride.", vector: [0, 1] },
      ];
      for (const fixture of fixtures) {
        const source = await request("/v1/sources", { method: "POST", body: JSON.stringify({ modality: "text", source_name: fixture.name, content: fixture.text }) });
        for (const chunk of source.chunks) {
          await request("/v1/fixture-vectors", { method: "POST", body: JSON.stringify({ synthetic_fixture: true, chunk_id: chunk.chunk_id, vector: fixture.vector }) });
        }
      }
      $("query").value = "bright light basil";
      $("fixture-query-vector").value = "[1, 0]";
      setStatus($("source-status"), "Loaded two synthetic sources and explicit fixture vectors. They are not production embeddings.");
    } catch (error) {
      setStatus($("source-status"), error.message, true);
    }
  });
  $("validate-citations").addEventListener("click", async () => {
    try {
      const payload = JSON.parse($("citation-payload").value);
      const result = await request("/v1/citations/validate", { method: "POST", body: JSON.stringify(payload) });
      const validation = result.citation_validation;
      setStatus($("citation-status"), validation.valid ? "Citation integrity passed; factual truth is not verified." : `Citation validation failed; candidate withheld. ${validation.errors.join("; ")}`, !validation.valid);
    } catch (error) {
      setStatus($("citation-status"), error.message, true);
    }
  });
  loadHealth();
})();
