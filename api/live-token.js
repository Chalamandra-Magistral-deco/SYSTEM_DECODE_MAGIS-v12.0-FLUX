import { requireProviderApiKey } from "../lib/provider-config.js";
import { enforceRateLimit } from "../lib/rate-limit.js";
import {
  assertRefundConfigured,
  authorizeRequest,
  startMagisOperation,
  completeOperation,
  refundCredits,
  CREDIT_COSTS,
  sendJson,
} from "../lib/commercial.js";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isDefinitiveProviderRejection(status) {
  return Number.isInteger(status)
    && status >= 400
    && status < 500
    && ![408, 409, 425].includes(status);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }

  if (!(await enforceRateLimit(req, res, {
    scope: "live-token",
    limit: 6,
    windowSeconds: 60,
  }))) return;

  let user;
  let operationId;
  let charged = false;
  let providerAttempted = false;

  try {
    ({ user } = await authorizeRequest(req));

    if (!(await enforceRateLimit(req, res, {
      scope: "live-token",
      limit: 6,
      windowSeconds: 60,
      includeIp: false,
      userId: user.id,
    }))) return;

    const requestId = req.headers["x-request-id"];

    if (typeof requestId !== "string" || !UUID_V4.test(requestId)) {
      return sendJson(res, 400, {
        error: "A valid UUID v4 X-Request-Id header is required.",
      });
    }

    // Validate configuration before reserving credits.
    const key = requireProviderApiKey("gemini");
    assertRefundConfigured();

    // Atomic operation creation and credit debit.
    const operation = await startMagisOperation(
      user.id,
      requestId,
      "live",
      CREDIT_COSTS.live,
    );

    operationId = operation.operationId;

    if (!operation.allowed) {
      const insufficient =
        operation.creditStatus === "insufficient_credits";

      return sendJson(res, insufficient ? 402 : 409, {
        error: insufficient
          ? "Insufficient credits."
          : "The operation could not be authorized.",
        operationId,
        status: operation.status,
      });
    }

    if (!operation.shouldExecute) {
      if (operation.status === "complete") {
        return sendJson(res, 409, {
          error: "This operation already completed. A new request ID is required for a new live token.",
          operationId,
        });
      }

      return sendJson(res, 202, {
        error: "The operation is already being processed or requires reconciliation.",
        operationId,
        status: operation.status,
        reconciliationRequired: operation.status === "uncertain",
      });
    }

    charged = true;

    const now = Date.now();

    const body = {
      uses: 1,
      expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
      liveConnectConstraints: {
        model: "gemini-3.8-live",
        config: {
          responseModalities: ["AUDIO"],
          sessionResumption: {},
        },
      },
    };

    // From this point onward, a lost response may mean Google
    // successfully issued a token. Never refund an unknown outcome.
    providerAttempted = true;

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify(body),
      },
    );

    if (!response.ok) {
      const providerStatus = response.status;
      const detail = await response.text().catch(() => "");

      const providerError = new Error(
        `Live token provisioning failed (${providerStatus}): ${detail.slice(0, 400)}`,
      );

      providerError.providerStatus = providerStatus;
      providerError.providerRejectionConfirmed =
        isDefinitiveProviderRejection(providerStatus);

      throw providerError;
    }

    const data = await response.json();
    const token = data?.name;

    if (typeof token !== "string" || !token) {
      const error = new Error("Live token was not returned.");
      error.reconciliationRequired = true;
      throw error;
    }

    // Persist only non-secret metadata. Never store the live token.
    await completeOperation(
      user.id,
      operationId,
      "complete",
      {
        provider: "gemini",
        capability: "live",
        token_issued: true,
      },
    );

    return sendJson(res, 200, { token });
  } catch (error) {
    const definitiveRejection =
      error?.providerRejectionConfirmed === true;

    if (charged && (!providerAttempted || definitiveRejection)) {
      try {
        await refundCredits(
          user.id,
          operationId,
          !providerAttempted
            ? "live_token_local_execution_failed"
            : "live_token_provider_rejected",
        );
      } catch (refundError) {
        console.error("MAGIS_LIVE_CREDIT_REFUND_ERROR", {
          operationId,
          userId: user?.id,
          error: refundError?.message,
        });

        return sendJson(res, 502, {
          error: "The operation failed, but its credit refund could not be confirmed. Contact support.",
          operationId,
        });
      }
    } else if (charged && providerAttempted) {
      // The provider may have processed the request.
      // Preserve the debit and require reconciliation.
      try {
        await completeOperation(
          user.id,
          operationId,
          "uncertain",
          null,
          "live_token_provider_result_uncertain",
        );
      } catch (stateError) {
        console.error("MAGIS_LIVE_UNCERTAIN_STATE_ERROR", {
          operationId,
          userId: user?.id,
          error: stateError?.message,
        });
      }

      return sendJson(res, 503, {
        error: "Live token status is uncertain. Credits remain reserved pending reconciliation.",
        operationId,
        reconciliationRequired: true,
      });
    }

    console.error("MAGIS_LIVE_TOKEN_ERROR", {
      operationId,
      userId: user?.id,
      error: error?.message,
    });

    const status = Number(error?.statusCode) || 502;

    return sendJson(res, status, {
      error: status === 402
        ? "Insufficient credits."
        : status === 401
          ? "Authentication required."
          : status === 403
            ? "Account is not authorized."
            : "Live service unavailable.",
      operationId,
    });
  }
}
