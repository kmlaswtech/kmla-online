import { ImageIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useRevalidator } from "react-router";

import { GroupAvatar } from "~/features/groups/components/group-avatar";
import {
  removeGroupMedia,
  replaceGroupMedia,
} from "~/features/groups/data/mutations";
import { groupKeys } from "~/features/groups/data/cache";
import { useGroupMediaUrl } from "~/features/groups/hooks/use-group-media-url";
import type {
  GroupDetail,
  GroupMediaSlot,
} from "~/features/groups/model/types";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { ImageCropper } from "~/shared/components/image-cropper";
import { useImageCrop } from "~/shared/hooks/use-image-crop";
import {
  compressImage,
  getImageDimensions,
  IMAGE_INPUT_ACCEPT,
  isSupportedImageInput,
  prepareImageInput,
} from "~/shared/lib/image/compress";
import { MAX_INPUT_FILE_BYTES } from "~/shared/lib/file-policy";
import { getQueryClient } from "~/shared/lib/query-client";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import { Spinner } from "~/shared/ui/spinner";

export function GroupMediaSettings({ group }: { group: GroupDetail }) {
  const iconUrl = useGroupMediaUrl(group.icon_path);
  const coverUrl = useGroupMediaUrl(group.cover_path);

  return (
    <Card className="rounded-none border-x-0 md:rounded-xl md:border">
      <CardHeader className="border-b">
        <CardTitle>그룹 프로필</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="relative aspect-[4/1] w-full overflow-hidden bg-gradient-to-br from-primary/25 via-primary/10 to-muted">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt="현재 그룹 커버"
                crossOrigin="anonymous"
                width={1200}
                height={300}
                className="size-full object-cover"
              />
            ) : group.cover_path ? null : (
              <div className="grid size-full place-items-center">
                <ImageIcon
                  aria-hidden="true"
                  className="size-7 text-muted-foreground/50"
                />
              </div>
            )}
          </div>
          <div className="flex min-h-20 items-end gap-3 px-4 pb-4">
            <GroupAvatar
              name={group.name}
              iconUrl={iconUrl}
              className="-mt-7 size-16 translate-y-2 rounded-xl text-xl"
            />
            <div className="min-w-0 flex-1 pb-2">
              <p className="truncate font-semibold">{group.name}</p>
              <p className="text-xs text-muted-foreground">
                멤버 {group.member_count.toLocaleString("ko-KR")}명
              </p>
            </div>
          </div>
        </div>

        <div className="divide-y rounded-xl border">
          <MediaField group={group} slot="icon" />
          <MediaField group={group} slot="cover" />
        </div>
      </CardContent>
    </Card>
  );
}

function MediaField({
  group,
  slot,
}: {
  group: GroupDetail;
  slot: GroupMediaSlot;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const revalidator = useRevalidator();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const isIcon = slot === "icon";
  const currentPath = isIcon ? group.icon_path : group.cover_path;

  const upload = async (cropped: File) => {
    setPending(true);
    setError(null);
    try {
      const file = await compressImage(cropped, isIcon ? "icon" : "banner");
      const [width, height] = await getImageDimensions(file);
      await replaceGroupMedia(group.group_id, slot, file, { width, height });
      await getQueryClient().invalidateQueries({
        queryKey: groupKeys.all,
        refetchType: "none",
      });
      await revalidator.revalidate();
    } catch {
      setError("이미지를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setPending(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };
  const crop = useImageCrop((file) => void upload(file));

  const selectFile = async (file: File | undefined) => {
    if (!file) return;
    if (!isSupportedImageInput(file) || file.size > MAX_INPUT_FILE_BYTES) {
      setError(
        "JPEG, PNG, WebP, HEIC, HEIF 이미지를 30MB 이하로 선택해 주세요.",
      );
      return;
    }
    setError(null);
    try {
      crop.start(await prepareImageInput(file));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "이미지를 처리하지 못했습니다.",
      );
    }
  };

  const remove = async () => {
    setPending(true);
    setError(null);
    try {
      await removeGroupMedia(group.group_id, slot);
      await getQueryClient().invalidateQueries({
        queryKey: groupKeys.all,
        refetchType: "none",
      });
      await revalidator.revalidate();
    } catch {
      setError("이미지를 제거하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">
          {isIcon ? "그룹 아이콘" : "커버 이미지"}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {isIcon ? "정사각형 · 최대 512px" : "4:1 가로형 · 긴 변 최대 2400px"}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_INPUT_ACCEPT}
          className="sr-only"
          onChange={(event) => void selectFile(event.target.files?.[0])}
          aria-label={`${isIcon ? "그룹 아이콘" : "커버 이미지"} 파일 선택`}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`${isIcon ? "그룹 아이콘" : "커버 이미지"} ${currentPath ? "변경" : "등록"}`}
          disabled={pending}
          onClick={() => inputRef.current?.click()}
        >
          {pending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <UploadIcon aria-hidden="true" />
          )}
          {currentPath ? "변경" : "등록"}
        </Button>
        {currentPath ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={`${isIcon ? "그룹 아이콘" : "커버 이미지"} 제거`}
            disabled={pending}
            onClick={() => setRemoveOpen(true)}
          >
            <Trash2Icon aria-hidden="true" /> 제거
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive sm:basis-full">
          {error}
        </p>
      ) : null}
      {crop.cropperProps ? (
        <ImageCropper
          {...crop.cropperProps}
          aspect={isIcon ? 1 : 4}
          maxOutputEdge={isIcon ? 512 : 2400}
          round={false}
          title={isIcon ? "그룹 아이콘 편집" : "그룹 커버 편집"}
        />
      ) : null}
      {removeOpen ? (
        <ConfirmDialog
          title={`${isIcon ? "그룹 아이콘" : "커버 이미지"} 삭제`}
          description={
            isIcon
              ? "현재 그룹 아이콘을 삭제할까요?"
              : "현재 커버 이미지를 삭제할까요?"
          }
          confirmLabel="삭제"
          destructive
          pending={pending}
          onCancel={() => setRemoveOpen(false)}
          onConfirm={() => {
            setRemoveOpen(false);
            void remove();
          }}
        />
      ) : null}
    </section>
  );
}
