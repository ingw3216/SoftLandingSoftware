
const API_KEY = process.env.FREESOUND_API_KEY || "";
const BASE_URL = "https://freesound.org/apiv2";

export interface FreesoundResult {
  id: number;
  name: string;
  username: string;
  duration: number;
  tags: string[]; // Added tags for AI context
  previews: {
    "preview-hq-mp3": string;
    "preview-lq-mp3": string;
  };
}

export const searchFreeSounds = async (query: string, limit: number = 5): Promise<FreesoundResult[]> => {
  if (!API_KEY) {
    console.warn("Missing FREESOUND_API_KEY; skipping Freesound search.");
    return [];
  }

  const url = `${BASE_URL}/search/text/?query=${encodeURIComponent(query)}&fields=id,name,previews,username,duration,tags&page_size=${limit}&token=${API_KEY}`;

  try {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Freesound API Error: ${response.status}`);
    }
    const data = await response.json();
    if (data.results && data.results.length > 0) {
        return data.results; // Return all candidates
    }
    return [];
  } catch (error) {
    console.error("Freesound search failed:", error);
    return [];
  }
};
