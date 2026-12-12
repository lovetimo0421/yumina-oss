import { create } from "zustand";

export type LibraryTab = "games" | "projects" | "assets" | "bundle" | "prompts";
export type LibraryGameSort = "title" | "recent" | "added";
export type LibraryGameFilter = "all" | "favorites" | "updates" | "unplayed" | "hidden" | `collection:${string}`;
export type LibraryProjectSort = "title" | "recent" | "releaseDate";
export type LibraryProjectSection = "drafts" | "inReview" | "rejected" | "published";

interface LibrarySearchStore {
  query: string;
  activeTab: LibraryTab;
  gameSort: LibraryGameSort;
  gameFilter: LibraryGameFilter;
  projectSort: LibraryProjectSort;
  /** 我的项目 sections the creator expanded past two rows (kept while the app is open). */
  projectSectionsOpen: Partial<Record<LibraryProjectSection, boolean>>;
  defaultViewRequestId: number;
  setQuery: (query: string) => void;
  setActiveTab: (activeTab: LibraryTab) => void;
  setGameSort: (gameSort: LibraryGameSort) => void;
  setGameFilter: (gameFilter: LibraryGameFilter) => void;
  setProjectSort: (projectSort: LibraryProjectSort) => void;
  setProjectSectionOpen: (section: LibraryProjectSection, open: boolean) => void;
  reset: () => void;
  requestDefaultView: () => void;
}

export const useLibrarySearchStore = create<LibrarySearchStore>((set) => ({
  query: "",
  activeTab: "games",
  gameSort: "recent",
  gameFilter: "all",
  projectSort: "title",
  projectSectionsOpen: {},
  defaultViewRequestId: 0,
  setQuery: (query) => set({ query }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setGameSort: (gameSort) => set({ gameSort }),
  setGameFilter: (gameFilter) => set({ gameFilter }),
  setProjectSort: (projectSort) => set({ projectSort }),
  setProjectSectionOpen: (section, open) =>
    set((state) => ({ projectSectionsOpen: { ...state.projectSectionsOpen, [section]: open } })),
  reset: () => set({ query: "" }),
  requestDefaultView: () =>
    set((state) => ({
      query: "",
      activeTab: "games",
      gameFilter: "all",
      defaultViewRequestId: state.defaultViewRequestId + 1,
    })),
}));
