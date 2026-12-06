import { google } from "googleapis";
import type { Config } from "./config.js";
import { PermanentError } from "./lib/retry.js";

export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl",
];

type OAuth2 = InstanceType<typeof google.auth.OAuth2>;

export function oauthClientCredentials(cfg: Config): { clientId: string; clientSecret: string } {
  if (cfg.YT_CLIENT_ID && cfg.YT_CLIENT_SECRET) return { clientId: cfg.YT_CLIENT_ID, clientSecret: cfg.YT_CLIENT_SECRET };
  const token = cfg.YT_TOKEN_JSON ? JSON.parse(cfg.YT_TOKEN_JSON) : {};
  if (token.client_id && token.client_secret) return { clientId: token.client_id, clientSecret: token.client_secret };
  const conf = cfg.YT_CLIENT_SECRET_JSON ? JSON.parse(cfg.YT_CLIENT_SECRET_JSON) : {};
  const c = conf.installed ?? conf.web ?? conf;
  if (c.client_id && c.client_secret) return { clientId: c.client_id, clientSecret: c.client_secret };
  throw new PermanentError("YouTube OAuth client missing: set YT_CLIENT_ID + YT_CLIENT_SECRET (or YT_CLIENT_SECRET_JSON)");
}

/** OAuth2 client with a refresh token; googleapis refreshes the access token automatically before each call. */
export function youtubeOAuthClient(cfg: Config, redirectUri = `http://127.0.0.1:${cfg.YT_OAUTH_REDIRECT_PORT}/oauth2callback`): OAuth2 {
  const { clientId, clientSecret } = oauthClientCredentials(cfg);
  const auth = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  const token = cfg.YT_TOKEN_JSON ? JSON.parse(cfg.YT_TOKEN_JSON) : {};
  const refresh = cfg.YT_REFRESH_TOKEN ?? token.refresh_token;
  if (refresh) auth.setCredentials({ refresh_token: refresh });
  return auth;
}
