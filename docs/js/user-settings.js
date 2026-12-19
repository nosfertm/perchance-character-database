// Import necessary modules
import { piniaUser, piniaTheme, piniaSiteConfig } from './store.js';
import { mountPage } from './app-shell.js';
import { ToastUtils } from './utils.js';
import { DatabaseService } from './supabase.js';

document.addEventListener('DOMContentLoaded', async () => {
    await mountPage({
        setup() {
            return {
                stTheme: piniaTheme(),
                stSite: piniaSiteConfig(),
                stUser: piniaUser()
            }
        },
        created() {
            piniaTheme().initTheme();
        },
        async mounted() {
            await this.stUser.getUser();
        },
        data() {
            return {
                // UI states
                loading: false,
                avatarFile: null,
                saveSuccess: false,
                saveError: null,
                deleting: false,
                deleteConfirmText: '',
                deleteError: ''
            };
        },
        methods: {

            // Get form values and update profile data
            getFormValues() {
                this.stUser.userData.nickname = document.querySelector('input[name="nickname"]').value || this.stUser.userData.nickname;
                this.stUser.userData.email = document.querySelector('input[name="email"]').value || this.stUser.userData.email;
                this.stUser.userData.bio = document.querySelector('textarea[name="bio"]').value || this.stUser.userData.bio;
                this.stUser.userData.public_profile = document.querySelector('input[name="public_profile"]:checked').value === 'true';
                this.stUser.userData.show_nsfw = document.querySelector('input[name="showNSFW"]:checked').value === 'true';
                this.stUser.userData.blur_nsfw = document.querySelector('input[name="blurNSFW"]:checked').value === 'true';
            },

            // This method is called when the user clicks the button to upload an avatar.
            // Handle avatar file selection and upload
            handleAvatarSelect() {
                // Create a hidden file input element
                const fileInput = document.createElement('input');

                // Set its properties
                fileInput.type = 'file';           // Set input type to file
                fileInput.accept = 'image/*';    // Accept only images
                fileInput.style.display = 'none';  // Hide the input from view

                // Add the file input to the document body
                document.body.appendChild(fileInput);

                // Define what happens when a file is selected
                fileInput.addEventListener('change', (event) => {
                    // Get the selected file
                    if (fileInput.files && fileInput.files[0]) {
                        const file = fileInput.files[0];

                        // Check if the file is an image
                        if (!file.type.startsWith('image/')) {
                            alert('Please select a valid image');
                            return;
                        }

                        // Check if the file size is under 100KB (102400 bytes)
                        if (file.size > 102400) {
                            alert('File size must be less than 100KB');
                            return;
                        }

                        // Store the selected file
                        this.avatarFile = file;

                        // Create a preview of the selected image
                        const reader = new FileReader();

                        // When the file is loaded, set the avatar image source
                        reader.onload = (e) => {
                            document.querySelector('.avatar').src = e.target.result;
                        };

                        // Start reading the file as a data URL
                        reader.readAsDataURL(file);
                    }

                    // Remove the file input from the document once we're done
                    document.body.removeChild(fileInput);
                });

                // Trigger the file selection dialog
                fileInput.click();
            },

            // Upload avatar
            async uploadAvatar() {
                if (!this.avatarFile) {
                    return null;
                }

                this.loading = true;
                try {
                    const { data, error } = await DatabaseService.uploadAvatar(this.avatarFile);

                    if (error) {
                        console.error('Error uploading avatar:', error);
                        return null;
                    }

                    // Return the avatar URL
                    const avatar = await this.stUser.fetchAndCacheAvatar(data);
                    return avatar;
                } catch (error) {
                    console.error('Error in uploadAvatar:', error);
                    return null;
                } finally {
                    this.loading = false;
                }
            },

            // Save profile changes
            async saveChanges() {
                this.loading = true;
                this.saveSuccess = false;
                this.saveError = null;

                try {
                    // Get latest form values
                    this.getFormValues();

                    // Upload avatar if selected
                    if (this.avatarFile) {
                        const avatarUrl = await this.uploadAvatar();
                        if (avatarUrl) {
                            this.stUser.userData.avatar_url = avatarUrl;
                        }
                    }

                    // Check if email changed
                    // const currentEmail = document.querySelector('input[name="email"]').value;
                    // if (this.user && this.user.email !== currentEmail) {
                    //     // Update email in auth system
                    //     const { error: emailError } = await DatabaseService.updateEmail(currentEmail);
                    //     if (emailError) {
                    //         this.saveError = 'Failed to update email. ' + emailError.message;
                    //         return;
                    //     }
                    // }

                    // Update profile
                    const { error } = await DatabaseService.update(
                        'user_profiles',
                        {
                            nickname: this.stUser.userData.nickname,
                            bio: this.stUser.userData.bio,
                            public_profile: this.stUser.userData.public_profile,
                            show_nsfw: this.stUser.userData.show_nsfw,
                            blur_nsfw: this.stUser.userData.blur_nsfw
                        }
                    );

                    if (error) {
                        this.saveError = 'Failed to update profile. ' + error.message;
                        return;
                    }

                    // Updates user_info on the local storage
                    const cachedUserData = JSON.parse(localStorage.getItem('user_basic_info')) || {};
                    const updatedUserData = {
                        ...cachedUserData,
                        ...(this.stUser.userData.nickname ? { nickname: this.stUser.userData.nickname } : {}),
                        ...(this.stUser.userData.bio ? { bio: this.stUser.userData.bio } : {}),
                        ...(this.stUser.userData.public_profile !== undefined ? { public_profile: this.stUser.userData.public_profile } : {}),
                        ...(this.stUser.userData.show_nsfw !== undefined ? { show_nsfw: this.stUser.userData.show_nsfw } : {}),
                        ...(this.stUser.userData.blur_nsfw !== undefined ? { blur_nsfw: this.stUser.userData.blur_nsfw } : {})
                    };

                    localStorage.setItem('user_basic_info', JSON.stringify(updatedUserData));

                    this.saveSuccess = true;

                    // Show success message
                    ToastUtils.showToast('The profile data was successfully updated!', 'Profile updated!', 'sucess')
                } catch (error) {
                    console.error('Error saving profile:', error);
                    this.saveError = 'An unexpected error occurred.';
                } finally {
                    this.loading = false;
                }
            },

            // Show delete account confirmation
            askDeleteAccount() {
                this.deleteConfirmText = '';
                this.deleteError = '';
                bootstrap.Modal.getOrCreateInstance(this.$refs.deleteAccountModal).show();
            },

            // Delete account (favorites, profile, avatar and auth user: see DatabaseService.deleteAccount)
            async confirmDeleteAccount() {
                if (this.deleting || this.deleteConfirmText !== 'DELETE') return;
                this.deleting = true;
                this.deleteError = '';

                try {
                    const { error } = await DatabaseService.deleteAccount();

                    if (error) {
                        this.deleteError = 'Failed to delete account: ' + (error.message || error);
                        return;
                    }

                    // Same cleanup as logout: cached profile, catalog and NSFW token
                    this.stUser.clearUser();

                    // Redirect to homepage after successful deletion
                    window.location.href = '/';
                } catch (error) {
                    console.error('Error deleting account:', error);
                    this.deleteError = 'An unexpected error occurred while deleting your account.';
                } finally {
                    this.deleting = false;
                }
            }
        }
    });
});