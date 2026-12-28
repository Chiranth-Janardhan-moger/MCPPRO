"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import useUser from "@/hooks/use-user";
import { MdOutlineMarkEmailRead } from "react-icons/md";
import { FaGithub, FaDiscord } from "react-icons/fa";
import { FcGoogle } from "react-icons/fc";
import Avatar from "./avatar";
export type IconKey = "email" | "github" | "discord" | "google";
export const authProvider = {
  email: {
    Icon: MdOutlineMarkEmailRead,
  },
  github: {
    Icon: FaGithub,
  },
  discord: {
    Icon: FaDiscord,
  },
  google: {
    Icon: FcGoogle,
  },
};
export default function ManageProfile() {
  const { data } = useUser();
  const provider = data?.app_metadata.provider;
  const AuthProviderIcon = authProvider[provider as IconKey]?.Icon ?? MdOutlineMarkEmailRead;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button id="manage-profile"></button>
      </DialogTrigger>
      <DialogContent className="max-h-dvh w-11/12 overflow-y-auto rounded-lg">
        <header className="min-w-0 space-y-2 pr-6">
          <DialogTitle>Account</DialogTitle>
          <DialogDescription>Manage your account info.</DialogDescription>
        </header>

        <section className="min-w-0 space-y-3">
          <h2 className="text-base font-semibold">Profile details</h2>
          <dl className="grid grid-cols-1 items-center gap-x-4 gap-y-2 border-t pt-4 text-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-4">
            <dt className="font-medium">Profile</dt>
            <dd className="mb-2 sm:mb-0"><Avatar /></dd>
            <dt className="font-medium">Email</dt>
            <dd className="mb-2 min-w-0 break-all text-muted-foreground sm:mb-0">{data?.email || 'Not available'}</dd>
            <dt className="font-medium">Connected accounts</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-2 break-all">
              <AuthProviderIcon aria-hidden="true" className="shrink-0" />
              <span className="capitalize">{provider ?? 'Email'}</span>
              {data?.user_metadata.user_name && (
                <span className="min-w-0 text-muted-foreground">{data.user_metadata.user_name}</span>
              )}
            </dd>
          </dl>
        </section>
      </DialogContent>
    </Dialog>
  );
}
