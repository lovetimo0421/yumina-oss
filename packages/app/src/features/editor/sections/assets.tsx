import { CardAssetsView } from "@/features/library/card-assets-view";
import { phoneNoteFold } from "../components/phone-chrome";

export function AssetsSection() {
  return (
    <div className="h-full overflow-y-auto p-6" {...phoneNoteFold()}>
      <CardAssetsView />
    </div>
  );
}
