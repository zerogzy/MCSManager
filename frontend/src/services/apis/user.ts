import { useDefineApi } from "@/stores/useDefineApi";

export const setUserApiKey = useDefineApi<
  {
    data: {
      enable: boolean;
    };
  },
  string
>({
  url: "/api/auth/api",
  method: "PUT"
});

export const updatePassword = useDefineApi<
  {
    data: {
      passWord: string;
    };
  },
  boolean
>({
  url: "/api/auth/update",
  method: "PUT"
});

export const bind2FA = useDefineApi<any, string>({
  url: "/api/auth/bind2fa",
  method: "POST"
});

export const confirm2FA = useDefineApi<
  {
    data: {
      enable: boolean;
      TOTPCode: string;
    };
  },
  undefined
>({
  url: "/api/auth/confirm2fa",
  method: "POST"
});

// The caller's SFTP password: generated (or reset when one exists) and returned once.
// unsyncedNodes: nodes the change could not be pushed to yet; it takes effect
// there once they reconnect to the panel.
export const generateSftpPassword = useDefineApi<
  any,
  { password: string; createdAt: number; unsyncedNodes?: string[] }
>({
  url: "/api/auth/sftp_password",
  method: "POST"
});

export const disableSftpPassword = useDefineApi<any, { unsyncedNodes?: string[] }>({
  url: "/api/auth/sftp_password",
  method: "DELETE"
});
