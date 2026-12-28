"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { PublicView } from "@/lib/supabase";

export type ViewPrivacy = {
  hidePersonalDetails: boolean;
  hiddenNames: string;
  reviewNewIssues: boolean;
  /** When review began. Kept while the option is off, so ticking it again cannot publish waiting issues. */
  reviewIssuesAfter: string | null;
  publishedLabelId: string;
};

export const DEFAULT_VIEW_PRIVACY: ViewPrivacy = {
  hidePersonalDetails: false,
  hiddenNames: "",
  reviewNewIssues: false,
  reviewIssuesAfter: null,
  publishedLabelId: "",
};

export function viewPrivacyFrom(view: PublicView): ViewPrivacy {
  return {
    hidePersonalDetails: view.hide_personal_details ?? false,
    hiddenNames: (view.hidden_names ?? []).join("\n"),
    reviewNewIssues: Boolean(view.review_issues_after),
    reviewIssuesAfter: view.review_issues_after ?? null,
    publishedLabelId: view.published_label_id ?? "",
  };
}

type PrivacyColumns = {
  hide_personal_details: boolean;
  hidden_names: string[];
  review_issues_after: string | null;
  published_label_id: string | null;
};

export function viewPrivacyColumns(privacy: ViewPrivacy): PrivacyColumns {
  return {
    hide_personal_details: privacy.hidePersonalDetails,
    hidden_names: [
      ...new Set(privacy.hiddenNames.split(/[\n,]/).map((name) => name.trim()).filter(Boolean)),
    ],
    review_issues_after: privacy.reviewNewIssues
      ? // The database turns "now" into its own time, so a wrong clock here cannot let issues through.
        privacy.reviewIssuesAfter ?? "now"
      : null,
    published_label_id: privacy.reviewNewIssues ? privacy.publishedLabelId || null : null,
  };
}

/** Only what was changed here, so saving a page that was left open cannot undo a change made elsewhere. */
export function changedPrivacyColumns(before: ViewPrivacy, after: ViewPrivacy): Partial<PrivacyColumns> {
  const saved = viewPrivacyColumns(before);
  return Object.fromEntries(
    Object.entries(viewPrivacyColumns(after)).filter(
      ([column, value]) => JSON.stringify(value) !== JSON.stringify(saved[column as keyof PrivacyColumns]),
    ),
  );
}

type ViewPrivacyFieldsProps = {
  id: string;
  value: ViewPrivacy;
  onChange: (value: ViewPrivacy) => void;
  labels: Array<{ id: string; name: string }>;
};

export function ViewPrivacyFields({ id, value, onChange, labels }: ViewPrivacyFieldsProps) {
  const reviewing = value.reviewNewIssues;
  const toggleHide = () => onChange({ ...value, hidePersonalDetails: !value.hidePersonalDetails });
  const toggleReview = () => onChange({ ...value, reviewNewIssues: !reviewing });

  return (
    <>
      <p className="text-xs text-muted-foreground">
        The two options below apply to this view only. Roadmaps and other views of
        the same source still show everything.
      </p>

      <div className="flex items-start space-x-3">
        <div className="flex-shrink-0 mt-0.5">
          <Checkbox checked={value.hidePersonalDetails} onChange={toggleHide} />
        </div>
        <div className="flex-1">
          <Label className="text-sm font-medium cursor-pointer" onClick={toggleHide}>
            Hide personal details
          </Label>
          <p className="text-xs text-muted-foreground mt-1">
            Hide names, email addresses, phone numbers and attachments
          </p>
        </div>
      </div>

      {value.hidePersonalDetails && (
        <div className="space-y-2 ml-7">
          <Label htmlFor={`${id}-hidden-names`}>Other names to hide</Label>
          <Textarea
            id={`${id}-hidden-names`}
            placeholder="One name per line"
            value={value.hiddenNames}
            onChange={(event) => onChange({ ...value, hiddenNames: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Team members and people who submitted issues are found automatically.
            Add anyone else who is mentioned by name.
          </p>
        </div>
      )}

      <div className="flex items-start space-x-3">
        <div className="flex-shrink-0 mt-0.5">
          <Checkbox checked={reviewing} onChange={toggleReview} />
        </div>
        <div className="flex-1">
          <Label className="text-sm font-medium cursor-pointer" onClick={toggleReview}>
            Review new issues before they appear
          </Label>
          <p className="text-xs text-muted-foreground mt-1">
            {reviewing && value.reviewIssuesAfter
              ? `Issues created after ${new Date(value.reviewIssuesAfter).toLocaleString()} stay hidden until you add the label below`
              : value.reviewIssuesAfter
                ? "Saving with this off will show every issue that is waiting for review"
                : "Existing issues stay visible. New ones stay hidden until you add a label"}
          </p>
        </div>
      </div>

      {reviewing && (
        <div className="space-y-2 ml-7">
          <Label htmlFor={`${id}-published-label`}>Label that publishes an issue</Label>
          <Select
            value={value.publishedLabelId}
            onValueChange={(publishedLabelId) => onChange({ ...value, publishedLabelId })}
          >
            <SelectTrigger id={`${id}-published-label`}>
              <SelectValue placeholder="Select a label" />
            </SelectTrigger>
            <SelectContent>
              {labels.map((label) => (
                <SelectItem key={label.id} value={label.id}>
                  {label.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!value.publishedLabelId && (
            <p className="text-xs text-muted-foreground">
              Without a label, new issues never appear on this view.
            </p>
          )}
        </div>
      )}
    </>
  );
}
