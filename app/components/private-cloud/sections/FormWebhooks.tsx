import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import FormErrorNotification from '@/components/generic/FormErrorNotification';
import { success, failure } from '@/components/notification';
import { upsertPrivateCloudProductWebhook } from '@/services/backend/private-cloud/webhooks';
import { PrivateCloudProductWebhookDetailDecorated } from '@/types/private-cloud';
import { cn } from '@/utils/js';
import { privateCloudProductWebhookBodySchema } from '@/validation-schemas';
import Webhooks from './Webhooks';

export default function FormWebhooks({
  disabled,
  data,
  className,
}: {
  disabled: boolean;
  data: PrivateCloudProductWebhookDetailDecorated;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [hasSecret, setHasSecret] = useState(Boolean(data.hasSecret));
  const [hasPassword, setHasPassword] = useState(Boolean(data.hasPassword));

  const methods = useForm({
    resolver: zodResolver(privateCloudProductWebhookBodySchema),
    defaultValues: {
      url: data.url ?? '',
      secret: '',
      username: data.username ?? '',
      password: '',
      clearSecret: false,
      clearPassword: false,
    },
  });

  return (
    <div className={cn(className)}>
      <FormProvider {...methods}>
        <FormErrorNotification />
        <form
          onSubmit={methods.handleSubmit(async (formData) => {
            if (disabled) return;

            try {
              const result = await upsertPrivateCloudProductWebhook(data.licencePlate, formData);
              if (result) {
                setHasSecret(Boolean(result.hasSecret));
                setHasPassword(Boolean(result.hasPassword));
                queryClient.setQueryData(['webhook', data.licencePlate], result);
                methods.reset({
                  url: result.url ?? '',
                  secret: '',
                  username: result.username ?? '',
                  password: '',
                  clearSecret: false,
                  clearPassword: false,
                });
                success({ title: 'Webhook', message: 'Updated!' });
              } else {
                failure({ title: 'Webhook', message: 'Failed to update!' });
              }
            } catch {
              failure({ title: 'Webhook', message: 'Failed to update!' });
            }
          })}
          autoComplete="off"
        >
          <Webhooks disabled={disabled} hasSecret={hasSecret} hasPassword={hasPassword} />
          {!disabled && (
            <Button variant="success" type="submit" className="mt-1">
              Update
            </Button>
          )}
        </form>
      </FormProvider>
    </div>
  );
}
