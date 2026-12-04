// Import necessary libraries 
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Initialize the Supabase client with your project URL and public key
const supabaseUrl = 'https://lpnsvjanyqhbknpedraq.supabase.co';
const supabaseKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxwbnN2amFueXFoYmtucGVkcmFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDEwNDcxMDEsImV4cCI6MjA1NjYyMzEwMX0.-9Qh-JaPPSBQJD96boDnMsqATveGnpx-DCXBC6K0Gpo';

export const supabase = createClient(supabaseUrl, supabaseKey);

/**
 * Database connector for Supabase operations
 * This file serves as a centralized connector between pages and Supabase
 */
export const DatabaseService = {
    /**
     * Fetch the current user's profile data.
     * The session is read from local storage (no network); only the profile row is fetched.
     * @param {Object} options
     * @param {boolean} options.skipProfile - Only resolve the session
     * @returns {Promise} Promise containing user, profile data or error
     */
    async getUserProfile({ skipProfile = false } = {}) {
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const user = session?.user;

            if (!user) {
                return { user: null, data: null, error: 'Not authenticated' };
            }
            if (skipProfile) {
                return { user, data: null, error: null };
            }

            // Private fields (show_nsfw, blur_nsfw...) are only readable through this function
            const { data, error } = await supabase.rpc('get_my_profile');

            if (error || !data) {
                console.error('Error fetching profile:', error || 'Profile not found');
                return { user, data: null, error: error || 'Profile not found' };
            }

            return { user, data, error: null };
        } catch (error) {
            console.error('Error in getUserProfile:', error);
            return { user: null, data: null, error };
        }
    },
    /**
   * Fetch data on the table
   * @returns {Promise} Promise containing user profile data or error
   */
    async select(table, errorMsg) {
        try {
            // Get the current authenticated user
            const { data: { user } } = await supabase.auth.getUser();

            if (!user) {
                return { data: null, error: 'Not authenticated' };
            }

            // Get the user's profile from the profiles table
            const { data, error } = await supabase
                .from(table)
                .select('*')
                .eq('id', user.id)
                .single();

            if (error) {
                console.error(`Error updating ${errorMsg || table}:`, error);
                return { data: null, error };
            }

            return { data, error: null };
        } catch (error) {
            console.error('Error in getUserProfile:', error);
            return { data: null, error };
        }
    },

    
    async advancedSelect(table, filters = {}, columns = '*', errorMsg) {
        try {
            let query = supabase.from(table).select(columns);
    
            // Apply filters if provided
            Object.entries(filters).forEach(([column, value]) => {
                query = query.eq(column, value);
            });
    
            const { data, error } = await query.single();
    
            if (error) {
                console.error(`Error fetching ${errorMsg || table}:`, error);
                return { data: null, error };
            }
    
            return { data, error: null };
        } catch (error) {
            console.error('Error in simpleSelect:', error);
            return { data: null, error };
        }
    },

    async update(table, updatedData, errorMsg) {
        try {
            // Get the current authenticated user
            const { data: { user } } = await supabase.auth.getUser();

            if (!user) {
                return { error: 'Not authenticated' };
            }

            // Update the profile with the new data
            const { data, error } = await supabase
                .from(table)
                .update(updatedData)
                .eq('id', user.id);

            if (error) {
                console.error(`Error updating ${errorMsg || table}:`, error);
                return { error };
            }

            return { data };
        } catch (error) {
            console.error('Error in updateTable:', error);
            return { error };
        }
    },

    /**
     * Upload a profile avatar image
     * @param {File} file - The image file to upload
     * @returns {Promise} Promise containing URL of uploaded avatar or error
     */
    async uploadAvatar(file) {
        try {
            // Get the current authenticated user
            const { data: { user } } = await supabase.auth.getUser();

            if (!user) {
                return { error: 'Not authenticated' };
            }

            // Create a consistent file path (without timestamp) so it always overwrites
            //const filePath = `user-avatars/${user.id}/avatar.png`;
            const filePath = `${user.id}/avatar.png`;

            // Upload the file to Supabase Storage with upsert to replace existing file
            const { data, error: uploadError } = await supabase
                .storage
                .from('user-avatars')
                .upload(filePath, file, {
                    cacheControl: '3600',
                    upsert: true  // This ensures the file is replaced if it already exists
                });

            if (uploadError) {
                console.error('Error uploading avatar:', uploadError);
                return { error: uploadError };
            }

            // Get the public URL for the uploaded file
            const { data: { publicUrl } } = supabase.storage
                .from('user-avatars')
                .getPublicUrl(filePath);

            // Update the user's profile with the new avatar URL
            const { error: updateError } = await supabase
                .from('user_profiles')
                .update({ avatar_url: publicUrl })
                .eq('id', user.id);

            if (updateError) {
                console.error('Error updating profile with avatar:', updateError);
                return { error: updateError };
            }

            //console.log("Avatar URL:", publicUrl);
            return { data: publicUrl };
        } catch (error) {
            console.error('Error in uploadAvatar:', error);
            return { error };
        }
    },

    /**
     * Sign out the current user
     * @returns {Promise} Promise containing success message or error
     */
    async signOut() {
        try {
            // Call Supabase auth API to sign out
            const { error } = await supabase.auth.signOut();

            if (error) {
                console.error('Error signing out:', error);
                return { error };
            }

            return true;
        } catch (error) {
            console.error('Unexpected error during logout:', error);
            return { error: 'An unexpected error occurred during logout.' };
        }
    },


    /**
     * Update user email address
     * @param {String} newEmail - The new email address
     * @returns {Promise} Promise containing result of the email update operation
     */
    async updateEmail(newEmail) {
        try {
            // Update email in auth system
            const { data, error } = await supabase.auth.updateUser({
                email: newEmail
            });

            if (error) {
                console.error('Error updating email:', error);
                return { error };
            }

            return { data };
        } catch (error) {
            console.error('Error in updateEmail:', error);
            return { error };
        }
    },




    /**
     * Delete the user's account and related data (favorites, profile, avatar, auth user)
     * The deletion itself runs in delete_my_account() (supabase/2026-12-04e_delete_my_account.sql)
     * @returns {Promise} Promise containing result of account deletion
     */
    async deleteAccount() {
        try {
            // Get the current authenticated user
            const { data: { user } } = await supabase.auth.getUser();

            if (!user) {
                return { error: 'Not authenticated' };
            }

            // Remove the avatar through the Storage API so the file itself is deleted.
            // Errors are ignored: there may be no avatar, and the SQL function cleans up too.
            const { error: storageError } = await supabase
                .storage
                .from('user-avatars')
                .remove([`${user.id}/avatar.png`]);

            if (storageError) {
                console.warn('Could not remove avatar before deletion:', storageError);
            }

            // Delete favorites, profile and auth user on the server
            const { error: deleteError } = await supabase.rpc('delete_my_account');

            if (deleteError) {
                console.error('Error deleting account:', deleteError);
                return { error: deleteError };
            }

            // The auth user no longer exists, so only clear the local session
            const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });

            if (signOutError) {
                console.warn('Error clearing session after deletion:', signOutError);
            }

            return { success: true };
        } catch (error) {
            console.error('Error in deleteAccount:', error);
            return { error };
        }
    },

    /**
     * Function to call stored procedures (functions) in Supabase with arguments
     * 
     * @param {string} functionName - Name of the function to be called in the database (e.g. 'get_characters')
     * @param {Object} args - Object containing the arguments for the function
     * @param {string} errorMsg - Custom error message (optional)
     * @returns {Object} Object containing the response data or error
     */
        async callFunction(functionName, args, errorMsg) {
            try {

                // Call the function directly with the args as the second parameter to rpc()
                const { data, error } = await supabase.rpc(functionName, args);

                // Check if there was an error in the call
                if (error) {
                    console.error(`Error calling function ${functionName}:`, error.message || error, error);
                    return { data: null, error };
                }

                // Return the obtained data
                return { data, error: null };
            } catch (error) {
                // Capture and handle unexpected exceptions
                console.error(`Error calling ${errorMsg || functionName}:`, error);
                return { data: null, error };
            }
        }

}