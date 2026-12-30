import { createClient } from "@supabase/supabase-js";

const url = "https://demo.invalid";
export const supabase = createClient(url, "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRlbW8iLCJyb2xlIjoiYW5vbiJ9.not-a-real-signature-demo-only");
