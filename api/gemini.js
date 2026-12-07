import { GoogleGenAI, Modality } from "@google/genai";
import Groq from "groq-sdk";
import { randomUUID } from "node:crypto";
import { providerForAction, requireProviderApiKey } from "../lib/provider-config.js";
import { enforceRateLimit } from "../lib/rate-limit.js";
import {
  assertRefundConfigured,
  authorizeRequest,
  refundCredits,
  CREDIT_COSTS,
  sendJson,
  createVideoOperation,
  bindVideoProviderOperation,
  getVideoOperation,
  completeVideoOperation,
  failVideoOperation,
  consumeCredits,
  startMagisOperation,
  completeOperation,
} from "../lib/commercial.js";

const groqClient = () => {
  return new Groq({ apiKey: requireProviderApiKey("groq") });
};

function getBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body;
}

function requireString(value, name, maxLength = 12000) {
  if (typeof value !== "string" || !value.trim()) {
    const error = new Error(`${name} is required.`);
    error.statusCode = 400;
    throw error;
  }
  if (value.length > maxLength) {
    const error = new Error(`${name} exceeds the allowed size.`);
    error.statusCode = 413;
    throw error;
  }
  return value;
}

function requireOneOf(value, allowed, name) {
  if (!allowed.includes(value)) {
    const error = new Error(`${name} is invalid.`);
    error.statusCode = 400;
    throw error;
  }
  return value;
}

async function handleText(payload) {
  const prompt = requireString(payload.prompt, "Prompt");
  const systemInstruction = typeof payload.systemInstruction === "string"
    ? payload.systemInstruction.slice(0, 6000)
    : undefined;

  const groq = groqClient();
  const completion = await groq.chat.completions.create({
    model: "llama-3.3-70b-versatile",
    messages: [
      ...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
      { role: "user", content: prompt },
    ],
    temperature: 0.7,
  });

  return { text: completion.choices?.[0]?.message?.content || "" };
}

async function handleThinking(payload) {
  const prompt = requireString(payload.prompt, "Prompt");
  const context = typeof payload.context === "string" ? payload.context.slice(0, 20000) : "";

  const groq = groqClient();
  const completion = await groq.chat.completions.create({
    model: "deepseek-r1-distill-llama-70b",
    messages: [
      { role: "system", content: "Eres un arquitecto de sistemas senior. Analiza el contexto y da una respuesta técnica, concisa y en español." },
      { role: "user", content: `Contexto: ${context}\n\nTarea: ${prompt}` },
    ],
    temperature: 1,
  });

  return { text: completion.choices?.[0]?.message?.content || "" };
}

async function handleSearch(ai, payload) {
  const query = requireString(payload.query, "Query", 4000);

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: query,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  return {
    text: response.text || "",
    grounding: response.candidates?.[0]?.groundingMetadata?.groundingChunks || [],
  };
}

async function handleImage(payload, key) {
  const prompt = requireString(payload.prompt, "Prompt");
  const aspectRatio = requireOneOf(
    payload.aspectRatio || "1:1",
    ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"],
    "Aspect ratio"
  );
  const size = requireOneOf(payload.size || "1K", ["1K", "2K", "4K"], "Image size");

  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": key,
    },
    body: JSON.stringify({
      model: "gemini-3.1-flash-image",
      input: prompt,
      response_format: {
        type: "image",
        mime_type: "image/png",
        aspect_ratio: aspectRatio,
        image_size: size,
      },
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Image generation failed (${response.status}): ${detail.slice(0, 500)}`);
  }

  const data = await response.json();
  const base64 = data?.output_image?.data;
  if (!base64) throw new Error("No image generated.");

  return { image: `data:image/png;base64,${base64}` };
}

async function handleSpeech(payload) {
  const text = requireString(payload.text, "Text", 16000);

  const response = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "playai-tts",
      input: text,
      voice: "Fritz-PlayAI",
      response_format: "wav",
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`TTS generation failed (${response.status}): ${detail.slice(0, 300)}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  return { audio: buffer.toString("base64") };
}

async function handleVideoStart(ai, payload, userId, operationId) {
  const prompt = requireString(payload.prompt, "Prompt", 8000);
  const aspectRatio = requireOneOf(
    payload.aspectRatio || "16:9",
    ["16:9", "9:16"],
    "Aspect ratio"
  );

  await createVideoOperation(userId, operationId);

  let operation;
  try {
    operation = await ai.models.generateVideos({
      model: "veo-3.1-generate-preview",
      prompt,
      config: {
        numberOfVideos: 1,
        resolution: "720p",
        aspectRatio,
      },
    });
  } catch (error) {
    const providerStatus = Number(error?.status ?? error?.statusCode);
    if (providerStatus >= 400 && providerStatus < 500 && providerStatus !== 408) {
      await failVideoOperation(userId, operationId);
      throw error;
    }

    console.error("MAGIS_VIDEO_START_RECONCILIATION_REQUIRED", {
      operationId,
      userId,
      providerStatus: Number.isFinite(providerStatus) ? providerStatus : null,
    });
    const reconciliationError = new Error(
      "Video start status is uncertain; provider execution may still be running.",
      { cause: error },
    );
    reconciliationError.statusCode = 503;
    reconciliationError.reconciliationRequired = true;
    reconciliationError.operationId = operationId;
    throw reconciliationError;
  }

  if (typeof operation?.name !== "string" || !operation.name.trim()) {
    console.error("MAGIS_VIDEO_START_RECONCILIATION_REQUIRED", {
      operationId,
      userId,
      providerStatus: null,
    });
    const reconciliationError = new Error(
      "Video start status is uncertain; provider execution may still be running.",
    );
    reconciliationError.statusCode = 503;
    reconciliationError.reconciliationRequired = true;
    reconciliationError.operationId = operationId;
    throw reconciliationError;
  }

  try {
    await bindVideoProviderOperation(
      userId,
      operationId,
      operation.name,
    );
  } catch (error) {
    console.error("MAGIS_VIDEO_BIND_RECONCILIATION_REQUIRED", {
      operationId,
      userId,
      providerOperationName: operation.name,
    });
    const reconciliationError = new Error(
      "The provider accepted the video operation, but tracking could not be confirmed.",
      { cause: error },
    );
    reconciliationError.statusCode = 503;
    reconciliationError.reconciliationRequired = true;
    reconciliationError.operationId = operationId;
    throw reconciliationError;
  }

  return { operationId };
}

async function handleVideoStatus(ai, payload, userId) {
  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let operationId =
    typeof payload?.operationId === "string" && payload.operationId.trim()
      ? payload.operationId.trim()
      : null;
  const requestId =
    typeof payload?.requestId === "string" && payload.requestId.trim()
      ? payload.requestId.trim()
      : null;

  if (!operationId && !requestId) {
    const error = new Error("Operation id or request id is required.");
    error.statusCode = 400;
    throw error;
  }

  if (operationId && !uuidRe.test(operationId)) {
    const error = new Error("Operation id is invalid.");
    error.statusCode = 400;
    throw error;
  }

  if (requestId && !uuidRe.test(requestId)) {
    const error = new Error("Request id is invalid.");
    error.statusCode = 400;
    throw error;
  }

  if (!operationId && requestId) {
    const admin = createServiceClient();
    const { data: magisRow, error: lookupError } = await admin
      .from("magis_operations")
      .select("operation_id")
      .eq("user_id", userId)
      .eq("request_id", requestId)
      .eq("capability", "videoStart")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) throw lookupError;
    if (!magisRow?.operation_id) {
      const error = new Error("Video operation not found for request id.");
      error.statusCode = 404;
      throw error;
    }
    operationId = magisRow.operation_id;
  }

  const owned = await getVideoOperation(userId, operationId);

  if (!owned) {
    const error = new Error("Video operation not found.");
    error.statusCode = 404;
    throw error;
  }

  if (owned.status === "failed") {
    await refundCredits(userId, operationId, "video_provider_failed");
    return {
      done: true,
      videoUrl: null,
    };
  }

  if (!owned.provider_operation_name) {
    return {
      done: false,
      videoUrl: null,
    };
  }

  const operation = await ai.operations.getVideosOperation({
    operation: {
      name: owned.provider_operation_name,
    },
  });

  const videoUri =
    operation?.response?.generatedVideos?.[0]?.video?.uri || null;

  if (operation?.done && videoUri) {
    await completeVideoOperation(
      userId,
      operationId,
      videoUri,
    );

    return {
      operationId,
      done: true,
      videoUrl: `/api/video?operationId=${encodeURIComponent(operationId)}`,
    };
  }

  if (operation?.done) {
    await failVideoOperation(userId, operationId);
    await refundCredits(userId, operationId, "video_provider_failed");
    return {
      done: true,
      videoUrl: null,
    };
  }

  return {
    operationId,
    done: Boolean(operation?.done),
    videoUrl: null,
  };
}

async function handleVideoAnalysis(ai, payload) {
  const videoBase64 = requireString(payload.videoBase64, "Video data", 4200000);
  const mimeType = requireString(payload.mimeType || "video/mp4", "MIME type", 100);
  const prompt = typeof payload.prompt === "string" && payload.prompt.trim()
    ? payload.prompt.slice(0, 6000)
    : "Analyze this video.";

  const normalized = videoBase64.includes(",") ? videoBase64.split(",")[1] : videoBase64;

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: normalized,
          },
        },
        { text: prompt },
      ],
    },
  });

  return { text: response.text || "" };
}

export const maxDuration = 30;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }

  const body = getBody(req);
  const action = body.action;
  const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
  const isVideoStatus = action === "videoStatus";
  const expensive = ["image", "speech", "videoStart", "videoAnalysis"].includes(action);
  const bucket = isVideoStatus ? "video-status" : expensive ? "media" : "text";
  const limit = isVideoStatus ? 20 : expensive ? 8 : 30;
  if (!(await enforceRateLimit(req, res, {
    scope: `gemini:${bucket}`, limit, windowSeconds: 60,
  }))) return;

  let user;
  let client;
  let operationId;
  let charged = false;
  let magisOperation = false;
  try {
    ({ user, client } = await authorizeRequest(req));
    if (!(await enforceRateLimit(req, res, {
      scope: `gemini:${bucket}`, limit, windowSeconds: 60, includeIp: false, userId: user.id,
    }))) return;
    if (!Object.hasOwn(CREDIT_COSTS, action) && action !== "videoStatus") {
      return sendJson(res, 400, { error: "Unknown API action." });
    }

    const provider = providerForAction(action);
    const key = requireProviderApiKey(provider);
    const ai = provider === "groq" ? null : new GoogleGenAI({ apiKey: key });

    if (action !== "videoStatus") {
      assertRefundConfigured();

      if (action === "videoStart") {
        // Vídeo conserva su ciclo especializado.
        operationId = randomUUID();
        await consumeCredits(user.id, operationId, action, CREDIT_COSTS[action]);
        charged = true;
      } else {
        const requestId = req.headers["x-request-id"];

        if (
          typeof requestId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
        ) {
          return sendJson(res, 400, {
            error: "A valid X-Request-Id UUID v4 header is required.",
          });
        }

        const resolved = await startMagisOperation(
          user.id,
          requestId,
          action,
          CREDIT_COSTS[action],
        );

        operationId = resolved.operationId;
        magisOperation = true;

        if (!resolved.allowed) {
          const error = new Error(
            resolved.creditStatus || "Insufficient credits.",
          );
          error.statusCode =
            resolved.creditStatus === "insufficient_credits" ? 402 : 403;
          throw error;
        }

        if (resolved.status === "complete") {
          if (resolved.resultPayload == null) {
            return sendJson(res, 409, {
              error: "Operation completed, but its result is unavailable.",
              operationId,
            });
          }

          return sendJson(res, 200, resolved.resultPayload);
        }

        if (!resolved.shouldExecute) {
          return sendJson(res, 202, {
            operationId,
            status: resolved.status,
            retryable: false,
            reconciliationRequired: resolved.status === "uncertain",
          });
        }

        charged = true;
      }
    }

    let result;
    switch (action) {
      case "text":
        result = await handleText(payload);
        break;
      case "thinking":
        result = await handleThinking(payload);
        break;
      case "search":
        result = await handleSearch(ai, payload);
        break;
      case "image":
        result = await handleImage(payload, key);
        break;
      case "speech":
        result = await handleSpeech(payload);
        break;
      case "videoStart":
        result = await handleVideoStart(ai, payload, user.id, operationId);
        break;
      case "videoStatus":
        result = await handleVideoStatus(ai, payload, user.id);
        break;
      case "videoAnalysis":
        result = await handleVideoAnalysis(ai, payload);
        break;
      default:
        return sendJson(res, 400, { error: "Unknown API action." });
    }

    if (magisOperation) {
      try {
        await completeOperation(user.id, operationId, "complete", result);
      } catch (error) {
        error.reconciliationRequired = true;
        error.operationId = operationId;
        throw error;
      }
    }

    return sendJson(res, 200, result);
  } catch (error) {
    const providerStatus = Number(
      error?.statusCode ??
      error?.status ??
      error?.response?.status
    );

    const definitiveRejection =
      Number.isInteger(providerStatus) &&
      providerStatus >= 400 &&
      providerStatus < 500 &&
      ![408, 409, 425].includes(providerStatus);

    // Once a provider call may have been accepted, an unknown outcome
    // must be reconciled instead of refunded or blindly retried.
    if (
      charged &&
      error?.reconciliationRequired !== true &&
      !definitiveRejection
    ) {
      error.reconciliationRequired = true;
      error.operationId = operationId;
    }

    if (charged && error?.reconciliationRequired === true) {
      if (magisOperation) {
        try {
          await completeOperation(
            user.id,
            operationId,
            "uncertain",
            null,
            "provider_result_uncertain",
          );
        } catch (stateError) {
          console.error("MAGIS_UNCERTAIN_STATE_ERROR", {
            operationId,
            userId: user.id,
            error: stateError?.message,
          });
        }
      }

      return sendJson(res, 503, {
        error: "Operation status is uncertain; credits remain reserved pending reconciliation.",
        operationId,
        reconciliationRequired: true,
      });
    }

    if (charged) {
      try {
        await refundCredits(
          user.id,
          operationId,
          "ai_execution_failed",
        );

        if (magisOperation) {
          await completeOperation(
            user.id,
            operationId,
            "failed",
            null,
            "ai_execution_failed",
          );
        }
      } catch (refundError) {
        console.error("MAGIS_CREDIT_REFUND_ERROR", {
          operationId,
          userId: user.id,
          error: refundError?.message,
        });
        return sendJson(res, 502, {
          error: "The AI request failed and its credit refund could not be confirmed. Contact support.",
        });
      }
    }

    const status = Number(error?.statusCode) || 502;
    const message = status === 402
      ? "Insufficient credits."
      : status >= 500
        ? "AI service unavailable. Check server configuration and provider status."
        : String(error?.message || "Request failed.");

    console.error("MAGIS_API_ERROR", {
      action,
      status,
      message: error?.message,
    });

    return sendJson(res, status, { error: message });
  }
}

// ============================================================
// Manejador de identidad de operación (Magis Protocol)
// ============================================================

export async function attachOperationContext(req, userId, capability, handler) {
  // 1. Leer o generar requestId
  const requestId = req.headers["x-request-id"] || crypto.randomUUID();

  // 2. Resolve intent and debit credits in one database transaction.
  const operation = await startMagisOperation(
    userId,
    requestId,
    capability,
    CREDIT_COSTS[capability],
  );

  const { operationId, status, isNew } = operation;

  if (!operation.allowed) {
    const error = new Error(operation.creditStatus || "Credit authorization failed.");
    error.statusCode =
      operation.creditStatus === "insufficient_credits" ? 402 : 403;
    throw error;
  }

  // Do not invoke the handler again for an existing execution.
  if (!operation.shouldExecute) {
    return {
      operationId,
      requestId,
      status,
      isNew: false,
      reused: true,
      resultPayload: operation.resultPayload,
    };
  }

  // 3. Execute business logic only after the atomic debit succeeds.
  const result = await handler({
    operationId,
    requestId,
    status,
    isNew,
  });

  return {
    operationId,
    requestId,
    status,
    isNew,
    ...result,
  };
}
