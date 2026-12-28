import { CATEGORIES, type Category } from '@wayfinder/shared';
import { PlaceName } from '../planning/PlaceName';

/** A provider name with its hidden label, or the user's own label as plain text. */
export function StopTitle({ name, label }: { name: string | null; label: string }) {
  return name === null ? <>{label}</> : <PlaceName name={name} />;
}

/** The category's words, or nothing for the destination. */
export const categoryLabel = (category: Category | null | undefined): string | null =>
  category ? CATEGORIES[category].label : null;
